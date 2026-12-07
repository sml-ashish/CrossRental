import { prisma } from "../lib/database";
import { AppError } from "../middleware/errorHandler";
import { findOverlappingReservation, reservationWindowForRfq } from "./reservations.service";
import { CraneStatus, QuotationStatus, RfqStatus } from "../generated/prisma/client";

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
        },
      },
      crane: { select: { currentStatus: true, isActive: true } },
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
  if (quotation.crane.currentStatus === CraneStatus.UNDER_MAINTENANCE) {
    return AppError.conflict("The crane on this quotation is under maintenance and cannot be awarded");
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
      `This crane is already reserved for ${clash.startDate.toISOString().slice(0, 10)} to ` +
        `${clash.endDate.toISOString().slice(0, 10)}; the crane is now reserved and cannot be awarded for an overlapping period`,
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
