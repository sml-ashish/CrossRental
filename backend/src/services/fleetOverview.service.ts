import { awardBlocker } from "./awardCheck.service";
import { prisma } from "../lib/database";
import { AppError } from "../middleware/errorHandler";
import { getSettings, type RateDayBasis } from "../utils/settings";
import { listCranes, type Actor, type CraneView } from "./crane.service";
import { reservationWindowForRfq } from "./reservations.service";
import { taggedCraneIdsOf } from "./rfq-snapshot";
import { todayUtcMidnight } from "../lib/dates";
import {
  QuotationStatus,
  RateBasis,
  ReservationStatus,
  ReservationType,
  RfqStatus,
} from "../generated/prisma/client";
import { daysPerMonthFor } from "../validation/quotationFields";

/**
 * The Fleet screen: SML's one-shot view of every approved vendor's cranes,
 * and the decision view behind each one.
 *
 * Three reads, nothing written:
 * - `fleetOverview` — the cranes with their live-quote, award and fulfilled
 *   counts, so a ruled list can say which cranes are in play;
 * - `craneQuotes` — every live quotation on one crane across RFQs, side by side
 *   with each quote as a day rate, so sales can decide where the crane goes;
 * - `craneFulfilled` — the enquiries the crane has served.
 *
 * Marking and awarding stay on their existing routes (`/rfqs/:id/quotations/
 * :id/mark|award`), so every rule they enforce applies here unchanged.
 */

function assertInternal(actor: Actor): void {
  if (actor.role !== "admin_user" && actor.role !== "sales_user") {
    throw AppError.forbidden("The fleet view is available to SML staff only");
  }
}

function num(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** A live quotation: the latest version, still submitted, on an RFQ still open. */
const LIVE_QUOTE = {
  isLatest: true,
  status: { in: [QuotationStatus.SUBMITTED] },
  rfq: { status: RfqStatus.OPEN },
};

/** A booking that served an enquiry line and was not released. */
const FULFILLED_BOOKING = {
  type: ReservationType.BOOKED,
  enquiryLineId: { not: null },
  status: { not: ReservationStatus.RELEASED },
};

export interface FleetCraneStats {
  /** Live quotations on open RFQs. */
  liveQuotes: number;
  /** The cheapest live total, for the list's "best offer" column. */
  lowestLiveTotal: number | null;
  awarded: number;
  fulfilled: number;
  /** Tagged on at least one open RFQ, quoted or not (brief 6.1 commitment). */
  onOpenRfq: boolean;
}

export type FleetCrane = CraneView & { stats: FleetCraneStats };

export async function fleetOverview(
  rawQuery: unknown,
  actor: Actor,
): Promise<{ cranes: FleetCrane[]; staleAfterDays: number }> {
  assertInternal(actor);
  const cranes = await listCranes(rawQuery, actor, null);
  const ids = cranes.map((crane) => crane.id);
  const settings = await getSettings();
  if (ids.length === 0) return { cranes: [], staleAfterDays: settings.staleFlagDays };

  const [live, awarded, fulfilled, openRecipients] = await Promise.all([
    prisma.quotation.groupBy({
      by: ["craneId"],
      where: { craneId: { in: ids }, ...LIVE_QUOTE },
      _count: { _all: true },
      _min: { totalQuotedValue: true },
    }),
    prisma.quotation.groupBy({
      by: ["craneId"],
      where: { craneId: { in: ids }, status: QuotationStatus.AWARDED },
      _count: { _all: true },
    }),
    prisma.reservation.groupBy({
      by: ["craneId"],
      where: { craneId: { in: ids }, ...FULFILLED_BOOKING },
      _count: { _all: true },
    }),
    // Every crane tagged on an open RFQ, quoted or not: the commitment is the
    // RFQ recipient's crane snapshot, not a quotation.
    prisma.rfqVendorRecipient.findMany({
      where: { rfq: { status: RfqStatus.OPEN } },
      select: { candidateSnapshot: true },
    }),
  ]);

  const liveBy = new Map(live.map((row) => [row.craneId, row]));
  const awardedBy = new Map(awarded.map((row) => [row.craneId, row._count._all]));
  const fulfilledBy = new Map(fulfilled.map((row) => [row.craneId, row._count._all]));
  const taggedOnOpen = new Set<string>();
  for (const recipient of openRecipients) {
    for (const craneId of taggedCraneIdsOf(recipient.candidateSnapshot)) taggedOnOpen.add(craneId);
  }

  return {
    staleAfterDays: settings.staleFlagDays,
    cranes: cranes.map((crane) => ({
      ...crane,
      stats: {
        liveQuotes: liveBy.get(crane.id)?._count._all ?? 0,
        lowestLiveTotal: num(liveBy.get(crane.id)?._min.totalQuotedValue),
        awarded: awardedBy.get(crane.id) ?? 0,
        fulfilled: fulfilledBy.get(crane.id) ?? 0,
        onOpenRfq: taggedOnOpen.has(crane.id),
      },
    })),
  };
}

/**
 * A quoted rate as a day rate, so a monthly quote and a daily quote compare.
 * The admin's day basis decides the month: calendar days (30), or the RFQ's
 * working days per month (26 when the RFQ does not say).
 */
export function dailyEquivalent(
  rate: number,
  basis: RateBasis,
  dayBasis: RateDayBasis,
  workingDaysPerMonth: number | null,
): number {
  if (basis === RateBasis.PER_DAY) return rate;
  // One conversion rule for every surface: the RFQ's own working-days figure
  // wins, the setting is the fallback (daysPerMonthFor, quotationFields).
  return rate / daysPerMonthFor({ rateDayBasis: dayBasis, workingDaysPerMonth });
}

export interface CraneQuote {
  quotationId: string;
  version: number;
  status: QuotationStatus;
  rfq: {
    id: string;
    rfqNumber: string;
    status: RfqStatus;
    quantity: number;
    awardedCount: number;
    siteLocation: string;
    requiredStartDate: string;
    startDateTbc: boolean;
    durationValue: number;
    durationUnit: string;
  };
  enquiry: { id: string; enquiryNo: string; lineNo: number } | null;
  vendorName: string | null;
  rentalRate: number;
  rateBasis: RateBasis;
  dailyRate: number;
  mobilisationCharges: number;
  demobilisationCharges: number;
  totalQuotedValue: number;
  taxBasis: string;
  distanceToSiteKm: number | null;
  availabilityConfirmed: boolean;
  availableFrom: string | null;
  acceptsCommercialTerms: boolean;
  deviationText: string | null;
  markReasonCode: string | null;
  markReasonText: string | null;
  submittedAt: string;
  /**
   * An existing booking of this crane that overlaps this RFQ's hire window.
   * The award route refuses such an award, so the view says why up front.
   */
  clash: { startDate: string; endDate: string } | null;
  /** Whether the award route would accept this quotation right now. */
  canAward: boolean;
  /** Why a submitted quotation cannot be awarded (the award's own message), or null. */
  awardBlocker: string | null;
  /** Whether the mark (Reject) route would accept it. */
  canMark: boolean;
}

export async function craneQuotes(
  craneId: string,
  actor: Actor,
): Promise<{ quotes: CraneQuote[] }> {
  assertInternal(actor);
  const crane = await prisma.crane.findUnique({
    where: { id: craneId },
    select: { id: true },
  });
  if (!crane) throw AppError.notFound("That crane does not exist");

  const settings = await getSettings();

  const [rows, bookings] = await Promise.all([
    prisma.quotation.findMany({
      where: { craneId, isLatest: true, status: { not: QuotationStatus.WITHDRAWN } },
      orderBy: { submittedAt: "desc" },
      select: {
        id: true,
        version: true,
        status: true,
        rentalRate: true,
        rateBasis: true,
        mobilisationCharges: true,
        demobilisationCharges: true,
        totalQuotedValue: true,
        taxBasis: true,
        distanceToSiteKm: true,
        availabilityConfirmed: true,
        availableFrom: true,
        acceptsCommercialTerms: true,
        deviationText: true,
        statusReasonCode: true,
        statusReasonText: true,
        submittedAt: true,
        vendor: { select: { name: true } },
        rfq: {
          select: {
            id: true,
            rfqNumber: true,
            status: true,
            quantity: true,
            siteLocation: true,
            requiredStartDate: true,
            startDateTbc: true,
            durationValue: true,
            durationUnit: true,
            workingDaysPerMonth: true,
            enquiryLine: {
              select: { lineNo: true, enquiry: { select: { id: true, enquiryNo: true } } },
            },
            _count: { select: { quotations: { where: { status: QuotationStatus.AWARDED } } } },
          },
        },
      },
    }),
    prisma.reservation.findMany({
      where: { craneId, status: ReservationStatus.ACTIVE },
      select: { startDate: true, endDate: true, quotationId: true },
    }),
  ]);

  const blockers = new Map(
    await Promise.all(
      rows
        .filter((row) => row.status === QuotationStatus.SUBMITTED)
        .map(async (row) => [row.id, (await awardBlocker(row.id))?.message ?? null] as const),
    ),
  );

  const quotes = rows.map((row): CraneQuote => {
    const rate = num(row.rentalRate) ?? 0;
    const dailyRate = dailyEquivalent(
      rate,
      row.rateBasis,
      settings.rateDayBasis,
      row.rfq.workingDaysPerMonth,
    );
    const awardedCount = row.rfq._count.quotations;
    const window = reservationWindowForRfq(row.rfq);
    // Its own award's booking is not a clash with itself.
    const clashRow = window
      ? bookings.find(
          (booking) =>
            booking.quotationId !== row.id &&
            booking.startDate <= window.end &&
            booking.endDate >= window.start,
        )
      : undefined;
    const clash = clashRow
      ? { startDate: clashRow.startDate.toISOString(), endDate: clashRow.endDate.toISOString() }
      : null;
    const open = row.rfq.status === RfqStatus.OPEN;
    const blocker = blockers.get(row.id);
    return {
      quotationId: row.id,
      version: row.version,
      status: row.status,
      rfq: {
        id: row.rfq.id,
        rfqNumber: row.rfq.rfqNumber,
        status: row.rfq.status,
        quantity: row.rfq.quantity,
        awardedCount,
        siteLocation: row.rfq.siteLocation,
        requiredStartDate: row.rfq.requiredStartDate.toISOString(),
        startDateTbc: row.rfq.startDateTbc,
        durationValue: num(row.rfq.durationValue) ?? 0,
        durationUnit: row.rfq.durationUnit,
      },
      enquiry: row.rfq.enquiryLine
        ? {
            id: row.rfq.enquiryLine.enquiry.id,
            enquiryNo: row.rfq.enquiryLine.enquiry.enquiryNo,
            lineNo: row.rfq.enquiryLine.lineNo,
          }
        : null,
      vendorName: row.vendor.name,
      rentalRate: rate,
      rateBasis: row.rateBasis,
      dailyRate,
      mobilisationCharges: num(row.mobilisationCharges) ?? 0,
      demobilisationCharges: num(row.demobilisationCharges) ?? 0,
      totalQuotedValue: num(row.totalQuotedValue) ?? 0,
      taxBasis: row.taxBasis,
      distanceToSiteKm: num(row.distanceToSiteKm),
      availabilityConfirmed: row.availabilityConfirmed,
      availableFrom: row.availableFrom?.toISOString() ?? null,
      acceptsCommercialTerms: row.acceptsCommercialTerms,
      deviationText: row.deviationText,
      markReasonCode: row.statusReasonCode,
      markReasonText: row.statusReasonText,
      submittedAt: row.submittedAt.toISOString(),
      clash,
      canAward: blocker === null,
      awardBlocker: blocker ?? null,
      canMark: open && row.status === QuotationStatus.SUBMITTED,
    };
  });

  return { quotes };
}

export interface FulfilledEnquiry {
  reservationId: string;
  startDate: string;
  endDate: string;
  enquiry: {
    id: string;
    enquiryNo: string;
    lineNo: number;
    shipToCity: string;
    siteStateName: string | null;
  };
  rfqNumber: string | null;
  rentalRate: number | null;
  rateBasis: RateBasis | null;
  totalQuotedValue: number | null;
}

export async function craneFulfilled(
  craneId: string,
  actor: Actor,
): Promise<{ enquiries: FulfilledEnquiry[] }> {
  assertInternal(actor);
  const rows = await prisma.reservation.findMany({
    // Past work only: what is running or still to come is in the upcoming reservations.
    where: {
      craneId,
      ...FULFILLED_BOOKING,
      OR: [{ status: ReservationStatus.COMPLETED }, { endDate: { lt: todayUtcMidnight() } }],
    },
    orderBy: { startDate: "desc" },
    select: {
      id: true,
      startDate: true,
      endDate: true,
      rfq: { select: { rfqNumber: true } },
      quotation: { select: { rentalRate: true, rateBasis: true, totalQuotedValue: true } },
      enquiryLine: {
        select: {
          lineNo: true,
          enquiry: {
            select: {
              id: true,
              enquiryNo: true,
              shipToCity: true,
              siteState: { select: { name: true } },
            },
          },
        },
      },
    },
  });

  return {
    enquiries: rows
      .filter((row) => row.enquiryLine !== null)
      .map((row) => ({
        reservationId: row.id,
        startDate: row.startDate.toISOString(),
        endDate: row.endDate.toISOString(),
        enquiry: {
          id: row.enquiryLine!.enquiry.id,
          enquiryNo: row.enquiryLine!.enquiry.enquiryNo,
          lineNo: row.enquiryLine!.lineNo,
          shipToCity: row.enquiryLine!.enquiry.shipToCity,
          siteStateName: row.enquiryLine!.enquiry.siteState?.name ?? null,
        },
        rfqNumber: row.rfq?.rfqNumber ?? null,
        rentalRate: num(row.quotation?.rentalRate),
        rateBasis: row.quotation?.rateBasis ?? null,
        totalQuotedValue: num(row.quotation?.totalQuotedValue),
      })),
  };
}
