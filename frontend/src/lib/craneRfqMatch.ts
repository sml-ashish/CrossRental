import type { RaisableLine } from "@/lib/enquiries";
import type { RequirementDistance, WindowAvailability } from "@/lib/craneProfile";
import { formatCapacityT } from "@/lib/format";
import { formatStartShort } from "@/lib/rfq-display";
import type { DurationUnit, RfqListRow } from "@/lib/rfqs";

/**
 * A client-side hint: how well does this crane fit this requirement?
 *
 * The server stays the source of truth. Nothing here decides whether an RFQ can
 * be sent or a line raised — it only sorts and explains, so a mismatch is
 * visible before someone spends a message on it. Best means exact crane type,
 * exact capacity and free for the whole hire window. Possible means the same
 * exact type and full availability, with capacity of at least (required − 50 t).
 * There is no upper bound — a bigger crane can always do the job. A crane
 * outside those rules is not offered at all. Distance is context only,
 * measured by the server's route pipeline, never by local geometry.
 */

export type MatchLevel = "best" | "possible";

export interface MatchReason {
  ok: boolean;
  text: string;
}

export interface CraneMatch {
  level: MatchLevel;
  /** False when the crane fails either badge rule; the row is never offered. */
  eligible: boolean;
  reasons: MatchReason[];
  /** Server-measured route distance when both ends can be placed. */
  distanceKm: number | null;
}

export interface MatchCrane {
  craneId: string;
  vendorId: string;
  vendorName: string;
  /** Equipment / serial registration number shown in the request window. */
  equipmentNumber: string | null;
  typeOfCraneCode: string;
  typeOfCraneName: string;
  capacityT: number;
  currentLocation: string;
  stateCode: string;
  stateName: string;
  availableFrom: string | null;
}

/** The calendar's free run for one crane, not the whole period on screen. */
export interface FreeWindow {
  from: string;
  to: string | null;
}

export interface MatchRequirement {
  craneTypeCode: string | null;
  craneTypeName: string | null;
  capacityT: number | null;
  requiredStartDate: string | null;
  durationValue: number | null;
  durationUnit: DurationUnit | null;
}

const DAY_MS = 86_400_000;

function dayValue(value: string | null | undefined): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) return null;
  const date = new Date(parsed);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

/** A UTC day number as the portal writes dates: "13 Nov". */
function dayLabel(value: number): string {
  return formatStartShort(new Date(value).toISOString());
}

function roundCapacity(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

/**
 * The last booked day for a hire starting on `startMs`.
 *
 * Months are calendar months with month-end clamping, never the 30-day pricing
 * conversion. The same rule lives in the reservation service; this copy only
 * lets the fit hint describe a window the server has already measured.
 */
function hireEnd(startMs: number, requirement: MatchRequirement): number | null {
  const { durationValue, durationUnit } = requirement;
  if (durationValue === null || durationValue <= 0 || durationUnit === null) return null;
  const units = Math.max(1, Math.ceil(durationValue));
  const start = new Date(startMs);

  if (durationUnit === "MONTHS") {
    const firstOfTarget = new Date(
      Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + units, 1),
    );
    const daysInTarget = new Date(
      Date.UTC(firstOfTarget.getUTCFullYear(), firstOfTarget.getUTCMonth() + 1, 0),
    ).getUTCDate();
    firstOfTarget.setUTCDate(Math.min(start.getUTCDate(), daysInTarget));
    return firstOfTarget.getTime() - DAY_MS;
  }
  return startMs + (units - 1) * DAY_MS;
}

export function requirementFromRfq(rfq: RfqListRow): MatchRequirement {
  return {
    craneTypeCode: rfq.craneType || null,
    craneTypeName: rfq.craneTypeRef?.name ?? rfq.craneType ?? null,
    capacityT: rfq.capacityT,
    requiredStartDate: rfq.requiredStartDate,
    durationValue: rfq.durationValue,
    durationUnit: rfq.durationUnit,
  };
}

export function requirementFromLine(line: RaisableLine): MatchRequirement {
  return {
    craneTypeCode: line.craneTypeCode,
    craneTypeName: line.craneTypeName,
    capacityT: line.capacityT,
    requiredStartDate: line.requiredStartDate,
    durationValue: line.durationValue,
    durationUnit: line.durationUnit,
  };
}

export function matchRequirement(
  crane: MatchCrane,
  requirement: MatchRequirement,
  freeWindow?: FreeWindow,
  availability?: WindowAvailability,
  distance?: RequirementDistance,
): CraneMatch {
  const reasons: MatchReason[] = [];

  // --- Type ---------------------------------------------------------------
  let typeOk = true;
  if (requirement.craneTypeCode) {
    typeOk = crane.typeOfCraneCode === requirement.craneTypeCode;
    reasons.push({
      ok: typeOk,
      text: typeOk
        ? `${crane.typeOfCraneName} matches the requirement`
        : `${crane.typeOfCraneName} vs ${requirement.craneTypeName ?? requirement.craneTypeCode} required`,
    });
  }

  // --- Capacity -----------------------------------------------------------
  // Exact capacity is the Best match. A crane with capacity ≥ (required − 50 t)
  // stays on the list as Possible — there is no upper bound, a bigger crane
  // can always do the job. Anything below that is not offered.
  let capacityOk = true;
  let capacityExact = true;
  if (requirement.capacityT !== null) {
    const required = requirement.capacityT;
    const difference = crane.capacityT - required;
    capacityExact = difference === 0;
    capacityOk = difference >= -50;
    reasons.push({
      ok: capacityOk,
      text: capacityExact
        ? `${formatCapacityT(roundCapacity(crane.capacityT))} exact for ${formatCapacityT(roundCapacity(required))} required`
        : capacityOk
          ? `${formatCapacityT(roundCapacity(crane.capacityT))} vs ${formatCapacityT(roundCapacity(required))} required · within tolerance`
          : `${formatCapacityT(roundCapacity(crane.capacityT))} vs ${formatCapacityT(roundCapacity(required))} required · below minimum`,
    });
  }

  // --- Availability -------------------------------------------------------
  // The server owns the answer: free from the required start through the last
  // booked day, with real calendar months. The local branch only covers the
  // moment before that answer arrives.
  let datesOk = true;
  const start = dayValue(requirement.requiredStartDate);
  if (start === null) {
    datesOk = false;
    reasons.push({ ok: false, text: "Required start date is missing" });
  } else if (availability) {
    if (!availability.available) {
      datesOk = false;
      reasons.push({
        ok: false,
        text: availability.message ?? "Not free for the whole hire window",
      });
    } else {
      reasons.push({
        ok: true,
        text:
          availability.startDate && availability.endDate
            ? `Free ${formatStartShort(availability.startDate)} – ${formatStartShort(availability.endDate)}`
            : "Free for the whole hire window",
      });
    }
  } else {
    const end = hireEnd(start, requirement);
    const freeFrom = dayValue(crane.availableFrom) ?? dayValue(freeWindow?.from ?? null);
    const freeTo = dayValue(freeWindow?.to ?? null);

    if (freeFrom !== null) {
      datesOk = freeFrom <= start;
      reasons.push({
        ok: datesOk,
        text: datesOk
          ? `Free from ${dayLabel(freeFrom)} · starts ${dayLabel(start)}`
          : `Free from ${dayLabel(freeFrom)}, job starts ${dayLabel(start)}`,
      });
    } else {
      // A crane with no release date is not "unrecorded" — AVAILABLE cranes do
      // not carry one. The server answer replaces this line when it arrives.
      reasons.push({ ok: true, text: `Hire starts ${dayLabel(start)}` });
    }

    if (end !== null && freeTo !== null) {
      const covered = end <= freeTo;
      datesOk = datesOk && covered;
      if (!covered) {
        reasons.push({
          ok: false,
          text: `Hire runs to ${dayLabel(end)}, past the free window`,
        });
      }
    }
  }

  // --- Location -----------------------------------------------------------
  // State mismatch and distance are context only: neither fails the match.
  // The number comes from the server's road pipeline; a fallback is marked
  // approximate here, never presented as a road distance.
  const km = distance?.km ?? null;
  if (km !== null) {
    reasons.push({
      ok: true,
      text: distance?.approximate ? `≈${km} km to the site` : `${km} km by road to the site`,
    });
  }

  return finish(typeOk, capacityOk, capacityExact, datesOk, reasons, km);
}

function finish(
  typeOk: boolean,
  capacityOk: boolean,
  capacityExact: boolean,
  datesOk: boolean,
  reasons: MatchReason[],
  km: number | null,
): CraneMatch {
  const eligible = typeOk && capacityOk && datesOk;
  return {
    level: eligible && capacityExact ? "best" : "possible",
    eligible,
    reasons,
    distanceKm: km,
  };
}

export function matchRfq(
  crane: MatchCrane,
  rfq: RfqListRow,
  freeWindow?: FreeWindow,
  availability?: WindowAvailability,
  distance?: RequirementDistance,
): CraneMatch {
  return matchRequirement(crane, requirementFromRfq(rfq), freeWindow, availability, distance);
}

export function matchLine(
  crane: MatchCrane,
  line: RaisableLine,
  freeWindow?: FreeWindow,
  availability?: WindowAvailability,
  distance?: RequirementDistance,
): CraneMatch {
  return matchRequirement(crane, requirementFromLine(line), freeWindow, availability, distance);
}

const LEVEL_RANK: Record<MatchLevel, number> = { best: 0, possible: 1 };

/**
 * Best first, then the soonest required start. A missing start sorts last
 * rather than pretending to be urgent.
 */
export function sortByFit<T extends { match: CraneMatch; requiredStartDate: string | null }>(
  rows: readonly T[],
): T[] {
  return [...rows].sort((a, b) => {
    const byLevel = LEVEL_RANK[a.match.level] - LEVEL_RANK[b.match.level];
    if (byLevel !== 0) return byLevel;
    const aStart = dayValue(a.requiredStartDate);
    const bStart = dayValue(b.requiredStartDate);
    if (aStart === null && bStart === null) return 0;
    if (aStart === null) return 1;
    if (bStart === null) return -1;
    return aStart - bStart;
  });
}
