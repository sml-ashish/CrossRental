import { prisma } from "../lib/database";
import { AppError } from "../middleware/errorHandler";
import { getSettings } from "../utils/settings";
import type { Actor } from "./crane.service";
import { dailyEquivalent } from "./fleetOverview.service";
import { reservationWindowForRfq } from "./reservations.service";
import {
  OfferParty,
  ReservationStatus,
  RfqStatus,
  ThreadStatus,
} from "../generated/prisma/client";

/**
 * The vendor's own cranes that are quoted on more than one live RFQ, side by
 * side, so the vendor can compare where each crane stands and decide.
 *
 * For each live crane quote it shows the latest offer only, whoever made it:
 * the vendor's own quote or SML's counter. Nothing about another vendor is
 * read. It also flags clashes: two RFQs needing the crane on overlapping
 * dates, and an RFQ whose dates hit a booking the crane already has.
 *
 * Read-only. Accepting an SML counter uses the existing thread accept route,
 * so its rules (whose turn it is, the version check) apply unchanged.
 */

/** Live = still being negotiated: not awarded, not closed. */
const LIVE: ThreadStatus[] = [
  ThreadStatus.WAITING_FOR_VENDOR,
  ThreadStatus.WAITING_FOR_SML,
  ThreadStatus.VENDOR_ACCEPTED,
];

export interface VendorCraneQuote {
  threadId: string;
  /** For the accept call's optimistic-concurrency check. */
  threadVersion: number;
  /** The quote thread's own status, as shown everywhere else in the portal. */
  status: ThreadStatus;
  /**
   * True when the latest offer is SML's counter, it is the vendor's turn, and
   * the crane is free to promise: the same rules the accept action enforces.
   */
  canAccept: boolean;
  /** Why an SML counter waiting on the vendor cannot be accepted; null otherwise. */
  acceptBlockedReason: string | null;
  rfq: {
    id: string;
    rfqNumber: string;
    siteLocation: string;
    siteStateName: string | null;
    requiredStartDate: string;
    startDateTbc: boolean;
    durationValue: number;
    durationUnit: string;
    /** The hire window the crane would be booked for; null while the start is TBC. */
    window: { start: string; end: string } | null;
  };
  latest: {
    offeredBy: "VENDOR" | "SML";
    version: number;
    rentalRate: number;
    rateBasis: "PER_DAY" | "PER_MONTH";
    /** The rate as a day rate, on the portal's day basis, so RFQs compare like for like. */
    dailyRate: number;
    mobilisationCharges: number;
    demobilisationCharges: number;
    totalQuotedValue: number;
    submittedAt: string;
  };
  clashes: {
    /** A booking (or a vendor block) the crane already has on these dates. */
    booked: { start: string; end: string; type: "BOOKED" | "BLOCKED" } | null;
    /** The other live RFQs that need this crane on overlapping dates. */
    overlapsWith: string[];
    /** Of those, one whose SML counter the vendor has accepted (shown, not blocking: only an award reserves). */
    acceptedOverlap: string | null;
  };
}

export interface VendorCraneQuotes {
  crane: {
    id: string;
    serialRegistrationNo: string;
    craneCode: string;
    typeOfCraneCode: string;
    capacityT: number;
    make: string | null;
    model: string | null;
  };
  quotes: VendorCraneQuote[];
}

function num(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

export async function vendorCraneQuotes(actor: Actor): Promise<{ cranes: VendorCraneQuotes[] }> {
  if (actor.role !== "vendor_user" || !actor.vendorId) {
    throw AppError.forbidden("This view is for vendors only");
  }
  const vendorId = actor.vendorId;

  const [settings, threads] = await Promise.all([
    getSettings(),
    prisma.quoteThread.findMany({
      where: {
        vendorId,
        status: { in: LIVE },
        rfq: { status: RfqStatus.OPEN },
        // A crane is "quoted" once there is an offer on the table.
        quotations: { some: {} },
      },
      select: {
        id: true,
        version: true,
        status: true,
        crane: {
          select: {
            id: true,
            serialRegistrationNo: true,
            craneCode: true,
            typeOfCraneCode: true,
            capacityT: true,
            make: true,
            model: true,
          },
        },
        rfq: {
          select: {
            id: true,
            rfqNumber: true,
            siteLocation: true,
            siteState: { select: { name: true } },
            requiredStartDate: true,
            startDateTbc: true,
            durationValue: true,
            durationUnit: true,
            workingDaysPerMonth: true,
          },
        },
        quotations: {
          orderBy: { version: "desc" },
          take: 1,
          select: {
            offeredBy: true,
            version: true,
            rentalRate: true,
            rateBasis: true,
            mobilisationCharges: true,
            demobilisationCharges: true,
            totalQuotedValue: true,
            submittedAt: true,
          },
        },
      },
    }),
  ]);

  const craneIds = [...new Set(threads.map((thread) => thread.crane.id))];
  const bookings = craneIds.length
    ? await prisma.reservation.findMany({
        where: { craneId: { in: craneIds }, status: ReservationStatus.ACTIVE },
        select: { craneId: true, startDate: true, endDate: true, type: true },
      })
    : [];

  const rows = threads.map((thread) => {
    const window = reservationWindowForRfq({
      requiredStartDate: thread.rfq.requiredStartDate,
      startDateTbc: thread.rfq.startDateTbc,
      durationValue: thread.rfq.durationValue,
      durationUnit: thread.rfq.durationUnit,
    });
    return { thread, window, latest: thread.quotations[0]! };
  });

  const byCrane = new Map<string, VendorCraneQuotes>();
  for (const { thread, window, latest } of rows) {
    const overlapping = window
      ? rows.filter(
          (other: (typeof rows)[number]) =>
            other.thread.id !== thread.id &&
            other.thread.crane.id === thread.crane.id &&
            other.window !== null &&
            other.window.start <= window.end &&
            other.window.end >= window.start,
        )
      : [];
    const overlapsWith = overlapping.map((other: (typeof rows)[number]) => other.thread.rfq.rfqNumber);
    const acceptedOverlap =
      overlapping.find((other: (typeof rows)[number]) => other.thread.status === ThreadStatus.VENDOR_ACCEPTED)?.thread.rfq.rfqNumber ??
      null;
    const booking = window
      ? bookings.find(
          (row) =>
            row.craneId === thread.crane.id &&
            row.startDate <= window.end &&
            row.endDate >= window.start,
        )
      : undefined;

    const counterWaiting =
      thread.status === ThreadStatus.WAITING_FOR_VENDOR && latest.offeredBy === OfferParty.SML;
    // Mirrors acceptanceClash() in thread.service, which the accept action enforces:
    // only a real reservation blocks; other accepted counters are not commitments.
    const acceptBlockedReason =
      counterWaiting && booking
        ? `This crane is ${booking.type === "BLOCKED" ? "blocked" : "booked"} for part of these dates.`
        : null;

    const quote: VendorCraneQuote = {
      threadId: thread.id,
      threadVersion: thread.version,
      status: thread.status,
      canAccept: counterWaiting && acceptBlockedReason === null,
      acceptBlockedReason,
      rfq: {
        id: thread.rfq.id,
        rfqNumber: thread.rfq.rfqNumber,
        siteLocation: thread.rfq.siteLocation,
        siteStateName: thread.rfq.siteState?.name ?? null,
        requiredStartDate: thread.rfq.requiredStartDate.toISOString(),
        startDateTbc: thread.rfq.startDateTbc,
        durationValue: num(thread.rfq.durationValue),
        durationUnit: thread.rfq.durationUnit,
        window: window ? { start: window.start.toISOString(), end: window.end.toISOString() } : null,
      },
      latest: {
        offeredBy: latest.offeredBy,
        version: latest.version,
        rentalRate: num(latest.rentalRate),
        rateBasis: latest.rateBasis,
        dailyRate: dailyEquivalent(
          num(latest.rentalRate),
          latest.rateBasis,
          settings.rateDayBasis,
          thread.rfq.workingDaysPerMonth,
        ),
        mobilisationCharges: num(latest.mobilisationCharges),
        demobilisationCharges: num(latest.demobilisationCharges),
        totalQuotedValue: num(latest.totalQuotedValue),
        submittedAt: latest.submittedAt.toISOString(),
      },
      clashes: {
        booked: booking
          ? { start: booking.startDate.toISOString(), end: booking.endDate.toISOString(), type: booking.type }
          : null,
        overlapsWith,
        acceptedOverlap,
      },
    };

    const entry = byCrane.get(thread.crane.id);
    if (entry) entry.quotes.push(quote);
    else
      byCrane.set(thread.crane.id, {
        crane: {
          id: thread.crane.id,
          serialRegistrationNo: thread.crane.serialRegistrationNo,
          craneCode: thread.crane.craneCode,
          typeOfCraneCode: thread.crane.typeOfCraneCode,
          capacityT: num(thread.crane.capacityT),
          make: thread.crane.make,
          model: thread.crane.model,
        },
        quotes: [quote],
      });
  }

  // Cranes in most demand first; within a crane, the highest day rate first.
  const cranes = [...byCrane.values()];
  for (const entry of cranes) entry.quotes.sort((a, b) => b.latest.dailyRate - a.latest.dailyRate);
  cranes.sort(
    (a, b) =>
      b.quotes.length - a.quotes.length ||
      a.crane.serialRegistrationNo.localeCompare(b.crane.serialRegistrationNo),
  );
  return { cranes };
}
