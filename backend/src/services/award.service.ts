import { prisma } from "../lib/database";
import { emailAmount, formatDate } from "../lib/emailFormat";
import { env } from "../config/env";
import { AppError } from "../middleware/errorHandler";
import { recordAudit } from "./audit.service";
import { awardBlocker } from "./awardCheck.service";
import { closeThreadsForAward, rejectThreadsOverlappingBooking } from "./thread.service";
import { onBooked, onVendorFinalised } from "./enquiryTrail.service";
import { sendTemplate, optionalBlock } from "./email.service";
import { getMasterLists } from "../utils/masterLists";
import {
  craneLabelOf,
  reservationWindowForRfq,
} from "./reservations.service";
import type { AuthedRequest } from "../middleware/auth";
import { awardQuotationSchema, type AwardQuotationInput } from "../validation/awardFields";
import {
  QuotationStatus,
  ReservationStatus,
  ReservationType,
  RfqStatus,
} from "../generated/prisma/client";

/**
 * Award (brief 6.7 as revised, M7 + phase B2).
 *
 * Sales-side comparison and selection screens are out of scope; they ship later
 * and will call this same function. That is why every rule lives here and the
 * controller only shapes HTTP — the future screen gets the behaviour for free
 * and cannot re-derive it differently.
 *
 * Phase B2 reworks what an award *is*. It no longer flips a flag on the crane;
 * it creates a dated **reservation** (brief 5.3/6.1). The consequences:
 *
 * - **Booked/Hired are never stored.** The winning crane keeps whatever status
 *   its vendor last set; its commitment is the reservation, and the badge is
 *   derived from that everywhere (see `reservations.service.ts`).
 * - **The window must be real.** The reservation starts on the enquiry's
 *   required start date and runs for the duration entered there, as calendar
 *   days or calendar months. The caller may still supply both dates explicitly,
 *   which is required when the start date is TBC.
 * - **A crane cannot be double-booked.** The award refuses a crane that is Under
 *   Maintenance or already has an overlapping ACTIVE reservation — the same rule
 *   the database enforces with `reservations_active_no_overlap`, so a second
 *   contract for the same crane in the same window is refused ("crane now
 *   reserved") rather than silently colliding.
 * - **Awards are partial until the quantity is met.** The RFQ's `quantity` is
 *   how many cranes the requirement is for, so one award on a quantity-2 RFQ
 *   leaves the other quotations open; only the award that reaches the quantity
 *   sets the remaining latest quotations to Rejected and closes the
 *   RFQ.
 *
 * Emails and audit entries follow the transaction. A failed email is logged and
 * swallowed: the award has happened, and the portal shows the result, so an SMTP
 * outage must not roll it back.
 *
 * P3 widens *who* may award: this one function is now the CR path from the
 * comparison screen (BPD 6.16), so `sales_user` may call it as well as admin.
 * There is still exactly one implementation — the screen calls this, not a copy.
 */

/**
 * Award is the one SML action that books a crane and emails every vendor on the
 * RFQ. Since P3 both internal roles may take it (the CR team owns the award; an
 * admin holds it as an override), but nobody else can. The service re-checks the
 * role, because a route mounted too loosely later must not widen this. A vendor
 * accepting a counter never reaches here: that only records their decision and
 * leaves the award to SML.
 */
function assertCanAward(actor: { role: AuthedRequest["user"]["role"] }): void {
  if (actor.role !== "admin_user" && actor.role !== "sales_user") {
    throw AppError.forbidden("Only SML staff can award a quotation");
  }
}

/**
 * Loads the quotation to award, with everything the transaction needs. The RFQ
 * carries the dates and quantity the reservation is built from.
 */
async function loadAwardableQuotation(rfqId: string, quotationId: string) {
  const quotation = await prisma.quotation.findFirst({
    where: { id: quotationId, rfqId },
    select: {
      id: true,
      rfqId: true,
      vendorId: true,
      craneId: true,
      threadId: true,
      version: true,
      isLatest: true,
      status: true,
      totalQuotedValue: true,
      rfq: {
        select: {
          id: true,
          rfqNumber: true,
          status: true,
          enquiryLineId: true,
          quantity: true,
          requiredStartDate: true,
          durationValue: true,
          durationUnit: true,
          startDateTbc: true,
        },
      },
      vendor: { select: { name: true } },
      crane: {
        select: {
          id: true,
          currentStatus: true,
          isActive: true,
          serialRegistrationNo: true,
          craneCode: true,
          capacityT: true,
          typeOfCrane: { select: { name: true } },
        },
      },
    },
  });
  if (!quotation) throw AppError.notFound("That quotation was not found on this RFQ");
  return quotation;
}

export interface AwardResult {
  awarded: true;
  quotationId: string;
  craneId: string;
  reservationId: string;
  reservationStart: string;
  reservationEnd: string;
  rfqNumber: string;
  /** False while the RFQ's quantity is not yet reached. */
  partial: boolean;
  quantity: number;
  awardedCount: number;
  rfqClosed: boolean;
  rejectedCount: number;
  notifiedAwarded: number;
  notifiedRejected: number;
}

export async function awardQuotation(
  rfqId: string,
  quotationId: string,
  raw: unknown,
  actor: { id: string; email: string; role: AuthedRequest["user"]["role"]; vendorId: string | null },
): Promise<AwardResult> {
  assertCanAward(actor);
  const input: AwardQuotationInput = awardQuotationSchema.parse(raw ?? {});

  // The award reason code is checked against the admin's list when it is
  // configured; an empty list means "not set up yet", not "no code allowed".
  if (input.reasonCode !== null && input.reasonCode !== undefined) {
    const codes = (await getMasterLists()).AWARD_REASON_CODES;
    const known = codes.some(
      (code) => code.toLowerCase() === input.reasonCode?.toLowerCase(),
    );
    if (codes.length > 0 && !known) {
      throw AppError.badRequest(
        `"${input.reasonCode}" is not one of the configured award reason codes`,
      );
    }
  }

  const quotation = await loadAwardableQuotation(rfqId, quotationId);
  const blocker = await awardBlocker(quotation.id);
  if (blocker) throw blocker;
  // The check above refused a TBC start, so the window is real.
  const window = reservationWindowForRfq(quotation.rfq)!;

  const alreadyAwarded = await prisma.quotation.count({
    where: { rfqId, status: QuotationStatus.AWARDED },
  });
  const quantity = quotation.rfq.quantity;
  const awardedCount = alreadyAwarded + 1;
  const closing = awardedCount >= quantity;

  const auditActor = {
    id: actor.id,
    email: actor.email,
    role: actor.role,
    vendorId: actor.vendorId,
  } as AuthedRequest["user"];

  // Rejected covers every *live* quotation on the RFQ: superseded versions
  // and withdrawn ones stay as they are, because their vendor already knows
  // their state and rewriting it would contradict what the history shows. Only
  // read when closing, since a partial award leaves them open.
  const liveOthers = closing
    ? await prisma.quotation.findMany({
        where: {
          rfqId,
          id: { not: quotation.id },
          isLatest: true,
          status: {
            in: [
              QuotationStatus.SUBMITTED,
              // A quotation already marked Rejected is still a live offer;
              // on close it keeps the same outcome rather than gaining a second
              // label for the same result.
              QuotationStatus.REJECTED,
            ],
          },
        },
        select: {
          id: true,
          threadId: true,
          vendorId: true,
          crane: { select: { typeOfCrane: { select: { name: true } }, capacityT: true, craneCode: true, serialRegistrationNo: true } },
          vendor: { select: { name: true } },
          totalQuotedValue: true,
        },
      })
    : [];

  const recipients = await prisma.rfqVendorRecipient.findMany({
    where: { rfqId },
    select: { vendorId: true, emails: true },
  });
  const emailsByVendor = new Map(recipients.map((r) => [r.vendorId, r.emails]));

  let reservationId = "";
  try {
    await prisma.$transaction(async (tx) => {
      await tx.quotation.update({
        where: { id: quotation.id },
        data: {
          status: QuotationStatus.AWARDED,
          statusReasonCode: input.reasonCode,
          statusReasonText: input.reason,
          statusChangedAt: new Date(),
          statusChangedById: actor.id,
        },
      });

      // The commitment is the reservation, not a status write (brief 6.1).
      const reservation = await tx.reservation.create({
        data: {
          craneId: quotation.craneId,
          startDate: window.start,
          endDate: window.end,
          type: ReservationType.BOOKED,
          status: ReservationStatus.ACTIVE,
          rfqId,
          quotationId: quotation.id,
          enquiryLineId: quotation.rfq.enquiryLineId,
          createdById: actor.id,
        },
        select: { id: true },
      });
      reservationId = reservation.id;

      // The commitment is the reservation, not a status write (brief 6.1): the
      // crane's own status stays the vendor's word underneath, and every screen
      // derives "Reserved" from this reservation's dates — Available until the
      // day before the hire starts, Reserved across the window. Writing
      // currentStatus = RESERVED here marked the crane committed from award day
      // instead of from the hire start.

      if (closing) {
        if (liveOthers.length > 0) {
          // A quotation already marked by SML keeps its own reason; only the
          // unmarked ones gain the award outcome, split by whether the winning
          // crane belongs to the same vendor.
          const markedAt = new Date();
          const markAwardLoss = async (ids: string[], code: string, text: string) => {
            if (ids.length === 0) return;
            await tx.quotation.updateMany({
              where: { id: { in: ids }, status: QuotationStatus.SUBMITTED },
              data: {
                status: QuotationStatus.REJECTED,
                statusReasonCode: code,
                statusReasonText: text,
                statusChangedAt: markedAt,
                statusChangedById: actor.id,
              },
            });
          };
          await markAwardLoss(
            liveOthers.filter((q) => q.vendorId === quotation.vendorId).map((q) => q.id),
            "OTHER_CRANE_AWARDED",
            "Another crane on this RFQ was awarded",
          );
          await markAwardLoss(
            liveOthers.filter((q) => q.vendorId !== quotation.vendorId).map((q) => q.id),
            "OTHER_VENDOR_AWARDED",
            "Another vendor was awarded",
          );
        }

      }

      // The RFQ reads Awarded as soon as one crane is booked. Partial awards
      // still leave the other threads open until their quantity is met.
      await tx.rfq.update({
        where: { id: rfqId },
        data: { status: RfqStatus.AWARDED },
      });
    });
  } catch (error) {
    if (error instanceof Error && error.message.includes("reservations_active_no_overlap")) {
      throw AppError.conflict(
        "This crane was just reserved for an overlapping period and cannot be awarded",
      );
    }
    throw error;
  }

  // The winning thread is AWARDED. Other open threads only close when this
  // award fills the RFQ; a partial award leaves them open for the balance.
  // Bookkeeping must never fail the award itself.
  try {
    await closeThreadsForAward(rfqId, quotation.threadId, closing);
  } catch (error) {
    console.error("[award] quote-thread bookkeeping failed", error);
  }

  // The crane is now booked for these dates, so its live quotes on other RFQs
  // for overlapping dates can no longer be met: reject them and tell the vendor.
  try {
    await rejectThreadsOverlappingBooking({
      craneId: quotation.craneId,
      bookedRfqId: rfqId,
      bookedRfqNumber: quotation.rfq.rfqNumber,
      start: window.start,
      end: window.end,
      actor,
      notify: true,
    });
  } catch (error) {
    console.error("[award] closing overlapping quotes failed", error);
  }

  // P1: an award creates the reservation, which is what "Booked" means for the
  // enquiry line. A partial award books its own line too; the roll-up then
  // reads Partially or Fully Finalised from the lines.
  //
  // P3 (BPD 6.16) puts Vendor Finalised before Booked, even though the trail
  // would let the reservation jump straight to Booked: the sequence is the
  // record of "a vendor was chosen" then "the crane was reserved", and audit
  // readers look for both.
  if (quotation.rfq.enquiryLineId) {
    await onVendorFinalised(quotation.rfq.enquiryLineId, actor);
    await onBooked(quotation.rfq.enquiryLineId, actor);
  }

  await recordAudit({
    entity: "quotation",
    entityId: quotation.id,
    action: "award",
    oldValue: { status: quotation.status, version: quotation.version },
    newValue: {
      status: QuotationStatus.AWARDED,
      craneId: quotation.craneId,
      reservationId,
      reservationStart: window.start.toISOString(),
      reservationEnd: window.end.toISOString(),
      // The crane's status is derived from this reservation at read time; the
      // award writes no status of its own.
      awardedCount,
      quantity,
      partial: !closing,
      rfqStatus: RfqStatus.AWARDED,
      notAwarded: liveOthers.map((q) => q.id),
      reason: input.reason ?? null,
      reasonCode: input.reasonCode ?? null,
    },
    craneId: quotation.craneId,
    actor: auditActor,
  });

  const portalBase = env.appUrl;
  const threadUrl = `${portalBase}/app/rfqs/${rfqId}?thread=${quotation.threadId}`;
  // The reservation period uses the portal's date vocabulary in vendor emails.
  const periodText =
    window.start.getTime() === window.end.getTime()
      ? formatDate(window.start)
      : `${formatDate(window.start)} – ${formatDate(window.end)}`;

  const awardedEmails = emailsByVendor.get(quotation.vendorId) ?? [];
  let notifiedAwarded = 0;
  for (const address of awardedEmails) {
    await sendTemplate({
      to: address,
      template: "thread_awarded",
      entity: "quotation",
      entityId: quotation.id,
      vars: {
        rfqNumber: quotation.rfq.rfqNumber,
        vendorName: quotation.vendor.name ?? "The vendor",
        craneLabel: craneLabelOf(quotation.crane),
        totalQuotedValue: emailAmount(Number(quotation.totalQuotedValue)),
        periodText,
        reasonBlock: optionalBlock(input.reason),
        threadUrl,
      },
    })
      .then((r) => {
        if (r.sent) notifiedAwarded += 1;
      })
      .catch((err) => console.error("[award] awarded email failed", err));
  }

  // Whichever vendor the RFQ was dispatched to, whichever address received the
  // enquiry receives the outcome — the same fail-per-address tolerance the
  // dispatch loop uses. Only a closing award has an outcome to tell the others.
  let notifiedRejected = 0;
  for (const other of liveOthers) {
    for (const address of emailsByVendor.get(other.vendorId) ?? []) {
      await sendTemplate({
        to: address,
        template: "thread_rejected",
        entity: "quotation",
        entityId: other.id,
        vars: {
          rfqNumber: quotation.rfq.rfqNumber,
          vendorName: other.vendor.name ?? "The vendor",
          craneLabel: craneLabelOf(other.crane),
          reasonBlock: optionalBlock(input.reason),
          threadUrl: `${portalBase}/app/rfqs/${rfqId}?thread=${other.threadId}`,
        },
      })
        .then((r) => {
          if (r.sent) notifiedRejected += 1;
        })
        .catch((err) =>
          console.error("[award] rejected email failed", err),
        );
    }
  }

  return {
    awarded: true,
    quotationId: quotation.id,
    craneId: quotation.craneId,
    reservationId,
    reservationStart: window.start.toISOString(),
    reservationEnd: window.end.toISOString(),
    rfqNumber: quotation.rfq.rfqNumber,
    partial: !closing,
    quantity,
    awardedCount,
    rfqClosed: closing,
    rejectedCount: liveOthers.length,
    notifiedAwarded,
    notifiedRejected,
  };
}
