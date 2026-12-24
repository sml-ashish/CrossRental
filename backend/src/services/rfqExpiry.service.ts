import { prisma } from "../lib/database";
import { RfqStatus, ThreadClosedReason } from "../generated/prisma/client";
import { env } from "../config/env";
import { toUtcMidnight } from "../validation/reservationFields";
import { sendTemplate } from "./email.service";
import { closeOpenThreadsForRfq } from "./thread.service";

/**
 * RFQ expiry (brief: an RFQ whose job start date has passed is dead).
 *
 * An open RFQ whose line's required start date is before today can no longer
 * be quoted — the job has already started. The nightly job moves those RFQs
 * to EXPIRED and emails every recipient, so a vendor never keeps preparing a
 * quote for a passed job. Idempotent: only OPEN rows are moved, and the
 * quote APIs independently refuse EXPIRED RFQs (quotation.service assertOpen).
 */
export async function expireOverdueRfqs(now = new Date()): Promise<number> {
  const today = toUtcMidnight(now);
  const overdue = await prisma.rfq.findMany({
    where: { status: RfqStatus.OPEN, requiredStartDate: { lt: today } },
    select: {
      id: true,
      rfqNumber: true,
      recipients: {
        select: {
          emails: true,
          vendor: { select: { name: true } },
        },
      },
    },
  });
  if (overdue.length === 0) return 0;

  const moved = await prisma.rfq.updateMany({
    where: { id: { in: overdue.map((rfq) => rfq.id) }, status: RfqStatus.OPEN },
    data: { status: RfqStatus.EXPIRED },
  });

  // Close each expired RFQ's live quote threads (same pattern as cancellation)
  // so no vendor or SML user can quote or counter on a dead RFQ. The rfq_expired
  // email below is the notification; no separate thread_closed mail goes out.
  for (const rfq of overdue) {
    await closeOpenThreadsForRfq(rfq.id, ThreadClosedReason.RFQ_EXPIRED).catch((error) => {
      console.error(`[rfq-expiry] closing threads for ${rfq.rfqNumber} failed`, error);
    });
  }

  await Promise.allSettled(
    overdue.flatMap((rfq) =>
      rfq.recipients.flatMap((recipient) =>
        recipient.emails.map((to) =>
          sendTemplate({
            to,
            template: "rfq_expired",
            entity: "rfq",
            entityId: rfq.id,
            vars: {
              rfqNumber: rfq.rfqNumber,
              vendorName: recipient.vendor.name ?? "Vendor",
              rfqUrl: `${env.appUrl}/app/rfqs/${rfq.id}`,
            },
          }).catch((error) => {
            // One failed address must not stop the others.
            console.error(`[rfq-expiry] expiry email to ${to} failed`, error);
          }),
        ),
      ),
    ),
  );

  return moved.count;
}
