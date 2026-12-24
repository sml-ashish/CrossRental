import { prisma } from "../lib/database";
import {
  CRANE_STATUS_LABELS,
  craneFreeFrom,
  isAvailableStatus,
  isMaintenanceStatus,
  isReservedStatus,
} from "../lib/craneStatus";
import { formatDate } from "../lib/emailFormat";
import { AppError } from "../middleware/errorHandler";
import { getCraneDetail, type Actor, type CraneView } from "./crane.service";
import {
  bookingCalendar,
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

  // The crane's own status says when it is free: now, on its date, or unknown
  // (Mobilization, Demobilization, or Not Available without a date).
  const free = craneFreeFrom({
    currentStatus: crane.currentStatus,
    availableFrom: crane.availableFrom ? new Date(crane.availableFrom) : null,
  });
  if (free.kind === "unknown") return null;
  // A free-from date that has already passed means the crane is free now (its
  // status simply has not been confirmed yet) — never show a next free date
  // in the past.
  const ownFreeMs = free.kind === "now" ? todayMs : free.date.getTime();
  candidates.push(Math.max(ownFreeMs, todayMs));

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
      label: CRANE_STATUS_LABELS.UNDER_MAINTENANCE,
      detail: crane.availableFrom
        ? `Available from ${crane.availableFrom.slice(0, 10)}`
        : "No available-from date recorded",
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
      detail: "No saved pin, so its distance is estimated from the place name",
    });
  }
  if (!crane.isActive) {
    maintenanceFlags.push({ code: "INACTIVE", label: "Inactive", detail: null });
  }

  const ratePerKm = pickRate(rates, {
    craneTypeCode: crane.typeOfCraneCode,
    capacityT: crane.capacityT,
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
  if (!line) throw AppError.notFound("That enquiry item was not found");
  if (!line.requiredStartDate) {
    throw AppError.badRequest("This enquiry item has no required start date");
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
  // SML may only pick an Available crane, or a Booked one free by the start
  // (decided 2026-12-14). Every other status is not offered.
  if (!isAvailableStatus(crane.currentStatus) && !isReservedStatus(crane.currentStatus)) {
    return {
      ...empty,
      ...dates,
      available: false,
      code: isMaintenanceStatus(crane.currentStatus) ? "UNDER_MAINTENANCE" : "STATUS_NOT_OFFERED",
      message: `Crane is ${CRANE_STATUS_LABELS[crane.currentStatus as keyof typeof CRANE_STATUS_LABELS] ?? crane.currentStatus}`,
    };
  }
  if (isReservedStatus(crane.currentStatus)) {
    if (!crane.availableFrom) {
      return {
        ...empty,
        ...dates,
        available: false,
        code: "RELEASE_DATE_MISSING",
        message: "Booked crane has no release date",
      };
    }
    const release = Date.parse(crane.availableFrom);
    if (release > window.start.getTime()) {
      return {
        ...empty,
        ...dates,
        available: false,
        code: "RELEASED_AFTER_START",
        message: `Booked until ${formatDate(crane.availableFrom)}`,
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
      message: `Booked ${formatDate(clash.startDate)} – ${formatDate(clash.endDate)}`,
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
  if (!line) throw AppError.notFound("That enquiry item was not found");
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
