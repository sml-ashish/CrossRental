import "dotenv/config";
import { prisma } from "./database";
import { rejectThreadsOverlappingBooking } from "../services/thread.service";

/**
 * One-time clean-up: for every crane already booked by an award, reject its
 * live quotes on other RFQs whose dates overlap the booking, with the booking
 * named in the audit trail. Awards made from now on do this themselves.
 *
 *   npx ts-node -T src/lib/closeBookedOverlaps.ts
 *
 * Sends no email. Safe to run again: closed quotes are not live any more.
 */
async function main() {
  const bookings = await prisma.reservation.findMany({
    where: { type: "BOOKED", status: "ACTIVE", rfqId: { not: null } },
    select: { craneId: true, startDate: true, endDate: true, rfq: { select: { id: true, rfqNumber: true } } },
  });

  let total = 0;
  for (const booking of bookings) {
    const closed = await rejectThreadsOverlappingBooking({
      craneId: booking.craneId,
      bookedRfqId: booking.rfq!.id,
      bookedRfqNumber: booking.rfq!.rfqNumber,
      start: booking.startDate,
      end: booking.endDate,
      actor: null,
      notify: false,
    });
    total += closed.length;
  }
  console.log(`Rejected ${total} overlapping quote(s) across ${bookings.length} booking(s).`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
