import { prisma } from "../lib/database";
import { AppError } from "../middleware/errorHandler";
import { findOverlappingReservation, reservationWindowForRfq } from "./reservations.service";
import { formatDate } from "../lib/emailFormat";
import { QuotationStatus, RfqStatus } from "../generated/prisma/client";
import { quoteBlockers } from "./quotation.service";

/**
 * Why this quotation cannot be awarded right now, or null if it can.
 *
 * The one list of award rules. The award itself throws the returned error, and
 * the crane page and the RFQ page use its message to disable "Award" / "Accept
 * & award", so a button is never offered for an award that would be refused.
 */
export async function awardBlocker(quotationId: string): Promise<AppError | null> {
  const quotation = await prisma.quotation.findUnique({
    where: { id: quotationId },
    select: {
      rfqId: true,
      craneId: true,
      version: true,
      isLatest: true,
      status: true,
      rfq: {
        select: {
          status: true,
          quantity: true,
          requiredStartDate: true,
          durationValue: true,
          durationUnit: true,
          startDateTbc: true,
          craneType: true,
          craneTypeRef: { select: { name: true } },
        },
      },
      crane: {
        select: {
          currentStatus: true,
          isActive: true,
          availableFrom: true,
          typeOfCraneCode: true,
          typeOfCrane: { select: { name: true } },
        },
      },
    },
  });
  if (!quotation) return AppError.notFound("That quotation was not found on this RFQ");

  if (!quotation.isLatest) {
    return AppError.conflict(
      `This quotation is superseded by version ${quotation.version + 1} or later. Award the latest version.`,
    );
  }
  if (quotation.status !== QuotationStatus.SUBMITTED) {
    return AppError.conflict(
      `This quotation is ${quotation.status.toLowerCase().replace(/_/g, " ")} and cannot be awarded.`,
    );
  }
  if (quotation.rfq.status === RfqStatus.CANCELLED) {
    return AppError.conflict("This RFQ was cancelled and cannot be awarded");
  }
  if (!quotation.crane.isActive) {
    return AppError.conflict(
      "The crane on this quotation has been deactivated by the vendor, so the award cannot be booked",
    );
  }
  // Re-checked at award (decided 2026-12-14): the crane must be of the
  // requested type and, by its current status, free by the required start. Its
  // status may have changed since the vendor quoted.
  const [blocker] = quoteBlockers(quotation.rfq, quotation.crane);
  if (blocker) {
    return new AppError(blocker.message.replace(/ (Quote a crane|Update its status|Pick another crane).*$/, " It cannot be awarded."), 409, blocker.code);
  }

  const window = reservationWindowForRfq(quotation.rfq);
  if (!window) {
    return AppError.badRequest(
      "This RFQ's start date is to be confirmed; set the RFQ start date before awarding",
    );
  }

  // One crane, one window. The database refuses a collision too; this names it.
  const clash = await findOverlappingReservation(quotation.craneId, window.start, window.end);
  if (clash) {
    return AppError.conflict(
      `This crane is already reserved for ${formatDate(clash.startDate)} – ${formatDate(clash.endDate)}; the crane is now reserved and cannot be awarded for an overlapping period`,
    );
  }

  const awarded = await prisma.quotation.count({
    where: { rfqId: quotation.rfqId, status: QuotationStatus.AWARDED },
  });
  if (awarded >= quotation.rfq.quantity) {
    return AppError.conflict("This RFQ has already been finalised");
  }
  return null;
}
