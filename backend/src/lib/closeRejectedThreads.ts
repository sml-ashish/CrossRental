import "dotenv/config";
import { prisma } from "./database";
import { recordAudit } from "../services/audit.service";

/**
 * One-time clean-up: quotes rejected from the crane page before a rejection
 * closed the negotiation left their threads open. This closes each such thread
 * as rejected by SML, with an audit entry. Rejections from now on do this
 * themselves.
 *
 *   npx ts-node -T src/lib/closeRejectedThreads.ts
 *
 * Sends no email. Safe to run again: closed threads are not live any more.
 */
async function main() {
  const threads = await prisma.quoteThread.findMany({
    where: {
      status: { in: ["WAITING_FOR_VENDOR", "WAITING_FOR_SML", "VENDOR_ACCEPTED"] },
      quotations: { some: { isLatest: true, status: "REJECTED" } },
    },
    select: { id: true, status: true, version: true, craneId: true },
  });

  let total = 0;
  for (const thread of threads) {
    const version = thread.version + 1;
    const updated = await prisma.quoteThread.updateMany({
      where: { id: thread.id, version: thread.version },
      data: { status: "CLOSED", closedReason: "REJECTED_BY_SML", closedAt: new Date(), version },
    });
    if (updated.count !== 1) continue;
    await recordAudit({
      entity: "quote_thread",
      entityId: thread.id,
      action: "reject",
      oldValue: { status: thread.status, version: thread.version },
      newValue: {
        status: "CLOSED",
        closedReason: "REJECTED_BY_SML",
        version,
        reason: "Quote was already marked Rejected; negotiation closed to match.",
      },
      craneId: thread.craneId,
    });
    total += 1;
  }
  console.log(`Closed ${total} thread(s) whose latest quote was already rejected.`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
