import { prisma } from "../lib/database";
import {
  isAvailableLikeStatus,
  isBusyStatus,
  isMaintenanceStatus,
} from "../lib/craneStatus";
import { AppError } from "../middleware/errorHandler";
import { getCraneDetail, type Actor, type CraneView } from "./crane.service";
import {
  bookingCalendar,
  deriveBookingBadge,
  findOverlappingReservation,
  reservationWindowForRfq,
  type CalendarView,
} from "./reservations.service";
import { loadRateTable, pickRate } from "./mobilisationCost.service";
import { distanceBetween, pointFromStored } from "./distance.service";
import { resolveSiteAnchor, type SiteAnchorRfq } from "./site-anchor.service";
import {
  DurationUnit,
  ReservationStatus,
  ReservationType,
} from "../generated/prisma/client";

/**
 * The crane detail screen (BPD 6.11).
 *
 * This composes the fleet read (`getCraneDetail`, which already enforces the
 * approved-vendor rule) with what the brief asks a detail screen to add: the
 * booking calendar, maintenance flags, the transport-cost assumption behind the
 * mobilisation estimate, and the next date the crane is actually free.
 *
 * It is SML-side work — a vendor already has their own fleet screens — and
 * nothing here is written, so there is no reservation or crane change hiding in
 * a screen that looks like a read.
 */

export interface MaintenanceFlag {
  code: string;
  label: string;
  detail: string | null;
}

export interface CraneReservation {
  id: string;
  type: ReservationType;
  status: ReservationStatus;
  startDate: string;
  endDate: string;
  /** Booked/Hired as derived for the vendor, from the reservation's dates. */
  badge: "BOOKED" | "HIRED" | null;
}

export interface CraneProfile {
  crane: CraneView;
  calendar: CalendarView;
  maintenanceFlags: MaintenanceFlag[];
  transportAssumptions: {
    ratePerKm: number | null;
    note: string;
  };
  nextAvailableDate: string | null;
  reservations: CraneReservation[];
}

const CALENDAR_DAYS = 90;

function assertInternal(actor: Actor): void {
  if (actor.role !== "admin_user" && actor.role !== "sales_user") {
    throw AppError.forbidden("Crane detail is available to SML staff only");
  }
}

function nextAvailable(
  crane: CraneView,
  reservations: Array<{ type: ReservationType; startDate: Date; endDate: Date }>,
  todayMs: number,
): string | null {
  const dayMs = 24 * 60 * 60 * 1000;
  const candidates: number[] = [];

  // MOB and DEMOB are informational, so the crane is free unless a reservation
  // or a reserve release date says otherwise.
  if (isAvailableLikeStatus(crane.currentStatus)) {
    candidates.push(todayMs);
  }
  if (isBusyStatus(crane.currentStatus) && crane.availableFrom) {
    candidates.push(Date.parse(crane.availableFrom));
  }
  if (isMaintenanceStatus(crane.currentStatus) && crane.expectedReadyDate) {
    candidates.push(Date.parse(crane.expectedReadyDate));
  }

  for (const reservation of reservations) {
    if (reservation.type !== ReservationType.BOOKED) continue;
    if (reservation.endDate.getTime() < todayMs) continue;
    // The crane is free the day after the booking window closes.
    candidates.push(reservation.endDate.getTime() + dayMs);
  }

  const usable = candidates.filter((value) => Number.isFinite(value));
  if (usable.length === 0) return null;
  return new Date(Math.max(...usable)).toISOString();
}

export async function craneProfile(actor: Actor, craneId: string): Promise<CraneProfile> {
  assertInternal(actor);
  const crane = await getCraneDetail(actor, craneId);

  const today = new Date();
  const todayMidnight = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  const from = new Date(todayMidnight).toISOString();
  const to = new Date(todayMidnight + CALENDAR_DAYS * 24 * 60 * 60 * 1000).toISOString();

  const [calendar, reservations, rates] = await Promise.all([
    bookingCalendar({ from, to, craneId }, actor),
    prisma.reservation.findMany({
      where: { craneId, status: ReservationStatus.ACTIVE },
      orderBy: { startDate: "asc" },
      select: { id: true, type: true, status: true, startDate: true, endDate: true },
    }),
    loadRateTable(),
  ]);

  const maintenanceFlags: MaintenanceFlag[] = [];
  if (isMaintenanceStatus(crane.currentStatus)) {
    maintenanceFlags.push({
      code: "UNDER_MAINTENANCE",
      label: "Under maintenance",
      detail: crane.expectedReadyDate
        ? `Expected ready ${crane.expectedReadyDate.slice(0, 10)}`
        : "No ready date recorded",
    });
  }
  if (crane.freshness.stale) {
    maintenanceFlags.push({
      code: "STALE",
      label: "Stale location or status",
      detail: `Not confirmed for ${crane.freshness.daysSinceUpdate} days`,
    });
  }
  if (crane.locationUnverified) {
    maintenanceFlags.push({
      code: "LOCATION_UNVERIFIED",
      label: "Location unverified",
      detail: "No coordinates, so it cannot be distance-sorted",
    });
  }
  if (crane.approvalStatus === "PENDING") {
    maintenanceFlags.push({
      code: "AWAITING_APPROVAL",
      label: "Awaiting fleet approval",
      detail: null,
    });
  }
  if (!crane.isActive) {
    maintenanceFlags.push({ code: "INACTIVE", label: "Inactive", detail: null });
  }

  const ratePerKm = pickRate(rates, {
    craneTypeCode: crane.typeOfCraneCode,
    capacityT: crane.capacityT,
    ownershipType: crane.ownershipType as "SML" | "VENDOR",
  });

  return {
    crane,
    calendar,
    maintenanceFlags,
    transportAssumptions: {
      ratePerKm,
      note:
        ratePerKm === null
          ? "No mobilisation rate is configured for this crane type and capacity band."
          : "Estimated from the mobilisation rate table; distance uses the geocoding provider in use.",
    },
    nextAvailableDate: nextAvailable(crane, reservations, todayMidnight),
    reservations: reservations.map((reservation) => ({
      id: reservation.id,
      type: reservation.type,
      status: reservation.status,
      startDate: reservation.startDate.toISOString(),
      endDate: reservation.endDate.toISOString(),
      badge: deriveBookingBadge(reservation, today),
    })),
  };
}

// ---------------------------------------------------------------------------
// One crane against one requirement window
// ---------------------------------------------------------------------------

export interface AvailabilitySource {
  rfqId?: string;
  lineId?: string;
}

export interface WindowAvailability {
  available: boolean;
  /** Inclusive UTC day keys: start … last booked day. */
  startDate: string | null;
  endDate: string | null;
  code: string | null;
  message: string | null;
  blocker: { startDate: string; endDate: string } | null;
}

function isoDay(value: Date): string {
  return value.toISOString().slice(0, 10);
}

async function requirementWindow(source: AvailabilitySource) {
  if (source.rfqId) {
    const rfq = await prisma.rfq.findUnique({
      where: { id: source.rfqId },
      select: {
        requiredStartDate: true,
        durationValue: true,
        durationUnit: true,
      },
    });
    if (!rfq) throw AppError.notFound("That RFQ was not found");
    if (!rfq.requiredStartDate) {
      throw AppError.badRequest("This RFQ has no required start date");
    }
    return {
      requiredStartDate: rfq.requiredStartDate,
      durationValue: rfq.durationValue,
      durationUnit: rfq.durationUnit ?? DurationUnit.DAYS,
    };
  }

  const line = source.lineId
    ? await prisma.enquiryLineItem.findUnique({
        where: { id: source.lineId },
        select: { requiredStartDate: true, durationValue: true, durationUnit: true },
      })
    : null;
  if (!line) throw AppError.notFound("That enquiry line was not found");
  if (!line.requiredStartDate) {
    throw AppError.badRequest("This enquiry line has no required start date");
  }
  return {
    requiredStartDate: line.requiredStartDate,
    durationValue: line.durationValue,
    durationUnit: line.durationUnit ?? DurationUnit.DAYS,
  };
}

/**
 * The plain availability answer the request window needs: is this crane free
 * for the whole hire, from the required start to the last booked day?
 *
 * The window comes from the server's calendar helper, so "nine months" means
 * nine real calendar months with month-end clamping — never a pricing
 * conversion. Reservations win over the crane's own status, and a RESERVED
 * crane is only offered once its release date is on or before the start.
 */
export async function checkCraneWindowAvailability(
  actor: Actor,
  craneId: string,
  source: AvailabilitySource,
): Promise<WindowAvailability> {
  assertInternal(actor);
  const requirement = await requirementWindow(source);
  const empty: Omit<WindowAvailability, "available"> = {
    startDate: null,
    endDate: null,
    code: null,
    message: null,
    blocker: null,
  };

  const crane = await getCraneDetail(actor, craneId);
  const window = reservationWindowForRfq({
    requiredStartDate: requirement.requiredStartDate,
    durationValue: requirement.durationValue,
    durationUnit: requirement.durationUnit,
  });
  if (!window) {
    throw AppError.badRequest("This requirement has no usable hire window");
  }
  const dates = {
    startDate: isoDay(window.start),
    endDate: isoDay(window.end),
  };

  if (!crane.isActive) {
    return {
      ...empty,
      ...dates,
      available: false,
      code: "INACTIVE",
      message: "Crane is deactivated",
    };
  }
  if (isMaintenanceStatus(crane.currentStatus)) {
    return {
      ...empty,
      ...dates,
      available: false,
      code: "UNDER_MAINTENANCE",
      message: "Crane is under maintenance",
    };
  }
  if (isBusyStatus(crane.currentStatus)) {
    if (!crane.availableFrom) {
      return {
        ...empty,
        ...dates,
        available: false,
        code: "RELEASE_DATE_MISSING",
        message: "Reserved crane has no release date",
      };
    }
    const release = Date.parse(crane.availableFrom);
    if (release > window.start.getTime()) {
      return {
        ...empty,
        ...dates,
        available: false,
        code: "RELEASED_AFTER_START",
        message: `Reserved until ${crane.availableFrom.slice(0, 10)}`,
      };
    }
  }

  const clash = await findOverlappingReservation(craneId, window.start, window.end);
  if (clash) {
    return {
      ...empty,
      ...dates,
      available: false,
      code: "RESERVATION_OVERLAP",
      message: `Booked ${isoDay(clash.startDate)} – ${isoDay(clash.endDate)}`,
      blocker: { startDate: isoDay(clash.startDate), endDate: isoDay(clash.endDate) },
    };
  }

  return {
    ...empty,
    ...dates,
    available: true,
    code: "FREE",
    message: `Free ${isoDay(window.start)} – ${isoDay(window.end)}`,
  };
}

// ---------------------------------------------------------------------------
// One crane to one job site, measured by the shared route pipeline
// ---------------------------------------------------------------------------

export interface RequirementDistance {
  /** `null` when either end cannot be placed. */
  km: number | null;
  /** True for a straight-line fallback or a city-level site anchor. */
  approximate: boolean;
  /** `road`, `straight_line`, or `null` when no distance could be measured. */
  method: string | null;
}

async function requirementSite(source: AvailabilitySource): Promise<SiteAnchorRfq | null> {
  if (source.rfqId) {
    const rfq = await prisma.rfq.findUnique({
      where: { id: source.rfqId },
      select: {
        siteLocation: true,
        siteStateCode: true,
        siteLatitude: true,
        siteLongitude: true,
        siteState: { select: { name: true } },
      },
    });
    if (!rfq) throw AppError.notFound("That RFQ was not found");
    return rfq;
  }

  const line = source.lineId
    ? await prisma.enquiryLineItem.findUnique({
        where: { id: source.lineId },
        select: {
          enquiry: {
            select: {
              shipToCity: true,
              siteStateCode: true,
              siteState: { select: { name: true } },
            },
          },
        },
      })
    : null;
  if (!line) throw AppError.notFound("That enquiry line was not found");
  return {
    siteLocation: line.enquiry.shipToCity,
    siteStateCode: line.enquiry.siteStateCode,
    siteLatitude: null,
    siteLongitude: null,
    siteState: line.enquiry.siteState,
  };
}

/**
 * Road distance from the crane to the requirement's site.
 *
 * The client never measures: it cannot see Google's route result, and a local
 * haversine would silently present a straight line as a road figure. The shared
 * distance service prefers a cached or live road route and labels any fallback,
 * while `resolveSiteAnchor` places a city-based site without writing a guessed
 * pin back to the RFQ.
 */
export async function checkCraneRequirementDistance(
  actor: Actor,
  craneId: string,
  source: AvailabilitySource,
): Promise<RequirementDistance> {
  assertInternal(actor);
  const [crane, site] = await Promise.all([
    prisma.crane.findUnique({
      where: { id: craneId },
      select: { latitude: true, longitude: true },
    }),
    requirementSite(source),
  ]);
  if (!crane) throw AppError.notFound("That crane was not found");

  const from = pointFromStored(crane.latitude, crane.longitude);
  const anchor = site ? await resolveSiteAnchor(site) : null;
  if (!from || !anchor) return { km: null, approximate: false, method: null };

  const distance = await distanceBetween(anchor.point, from);
  if (!distance) return { km: null, approximate: false, method: null };

  return {
    km: Number(distance.km.toFixed(1)),
    approximate: distance.approximate || anchor.approximate,
    method: distance.method,
  };
}
