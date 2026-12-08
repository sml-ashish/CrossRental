import { prisma } from "../lib/database";
import {
  AVAILABLE_LIKE_STATUSES,
  AVAILABLE_ONLY_STATUSES,
  BUSY_STATUSES,
  isBusyStatus,
} from "../lib/craneStatus";
import { distancesFrom, distancesToPlaces, type Distance } from "./distance.service";
import { resolveSiteAnchor } from "./site-anchor.service";
import { getSettings } from "../utils/settings";
import { reservationWindowForRfq } from "./reservations.service";
import {
  ReservationStatus,
  OnboardingStatus,
  CraneStatus,
} from "../generated/prisma/client";
import type { DurationUnit, OwnershipType } from "../generated/prisma/client";

/**
 * The candidate picker (brief 6.9): which vendor cranes could answer this RFQ,
 * nearest first.
 *
 * **Eligibility is a server-side filter, and it is deliberately not the same
 * filter as "who may receive an RFQ".** Brief 6.9 asks for cranes belonging to
 * approved vendors; brief 6.7 additionally requires the vendor to have an active
 * user before it can be *sent* one. The picker is a search aid and may show a
 * vendor who has since deactivated their only user; `sendRfq` re-checks at send
 * time and refuses. Both rules are enforced, in the right place, rather than one
 * being stretched to cover the other.
 *
 * **Capacity matches the shared best-fit band.** The RFQ states one required
 * tonnage; there is no at-least/exact switch. Both recommendation surfaces —
 * Find cranes and the RFQ Vendors tab — ask for the best-fit set: the exact
 * type, a capacity within 50 t either way, and free for the whole hire window.
 * The rule lives once in `bestFitCapacityRange()` and `compareBestFitCapacity()`
 * below; distance sorts only reorder that set.
 */

/**
 * How a list is fetched. `technical` is the stored snapshot; `distance` is
 * computed live. Both ask for the same best-fit cranes — only the ordering chip
 * decides whether capacity or distance leads the display.
 */
export type CandidateMode = "technical" | "distance";

export interface CandidateCrane {
  craneId: string;
  vendorId: string;
  vendorName: string;
  typeOfCraneCode: string;
  typeOfCraneName: string;
  capacityT: number;
  /** True when the crane is lighter than the RFQ asks for (distance mode only). */
  belowRequiredCapacity: boolean;
  make: string;
  model: string;
  /** The crane's equipment / serial registration number. */
  serialRegistrationNo: string;
  yom: number | null;
  currentStatus: string;
  currentLocation: string;
  stateCode: string;
  stateName: string;
  availableFrom: string | null;
  loadChartFileName: string | null;
  /** Brief 6.9 boom warnings (P2): the offered crane's own lengths, in metres. */
  mainBoomM: number | null;
  fixedJibM: number | null;
  luffingJibM: number | null;
  windJibM: number | null;
  /** P2: drives the mobilisation rate band lookup. */
  ownershipType: OwnershipType;
  /** True when the crane is RESERVED but free by the required start date. */
  availableInTime: boolean;
  /** The crane's stored pin, when it has one. Additive: route drawing needs it. */
  latitude: number | null;
  longitude: number | null;
  locationUnverified: boolean;
  stale: boolean;
  daysSinceUpdate: number;
  /** When the crane's details were last edited, for the picker's freshness line. */
  lastUpdatedAt: string;
  /** When the crane's location (or status / release date) was last updated. */
  locationUpdatedAt: string;
  distanceKm: number | null;
  distanceMethod: string | null;
  distanceApproximate: boolean;
}

export interface CandidateGroup {
  vendorId: string;
  vendorName: string;
  /** Nearest crane first (brief 6.9: "grouped by vendor, nearest crane first"). */
  nearestKm: number | null;
  distanceMethod: string | null;
  distanceApproximate: boolean;
  cranes: CandidateCrane[];
}

export interface CandidateList {
  /** Which ranking produced this list. */
  mode: CandidateMode;
  site: {
    siteLocation: string;
    stateCode: string;
    stateName: string;
    latitude: number | null;
    longitude: number | null;
    locationUnverified: boolean;
  };
  /** False only when no pin, provider geocode, or real city/state anchor exists. */
  distancesAvailable: boolean;
  located: CandidateGroup[];
  unverified: CandidateCrane[];
  /** `best_fit` for recommendation callers; the opt-out path uses `gte`. */
  capacityMatch: "best_fit" | "gte" | "none";
  capacitySummary: string;
  /** Brief C3: true when the RFQ has no fixed start, so date checks were skipped. */
  startDateTbc: boolean;
  /** The notice to show beside the list when dates could not be checked. */
  notice: string | null;
}

const CANDIDATE_SELECT = {
  id: true,
  vendorId: true,
  typeOfCraneCode: true,
  capacityT: true,
  make: true,
  model: true,
  serialRegistrationNo: true,
  yom: true,
  currentStatus: true,
  currentLocation: true,
  stateCode: true,
  availableFrom: true,
  loadChartFileName: true,
  mainBoomM: true,
  fixedJibM: true,
  luffingJibM: true,
  windJibM: true,
  ownershipType: true,
  latitude: true,
  longitude: true,
  statusUpdatedAt: true,
  updatedAt: true,
  typeOfCrane: { select: { name: true } },
  state: { select: { name: true } },
  vendor: { select: { id: true, name: true, onboardingStatus: true } },
} as const;

type CandidateRow = {
  id: string;
  vendorId: string;
  typeOfCraneCode: string;
  capacityT: unknown;
  make: string;
  model: string;
  serialRegistrationNo: string;
  yom: number | null;
  currentStatus: string;
  currentLocation: string;
  stateCode: string;
  availableFrom: Date | null;
  loadChartFileName: string | null;
  mainBoomM: unknown;
  fixedJibM: unknown;
  luffingJibM: unknown;
  windJibM: unknown;
  ownershipType: string;
  latitude: unknown;
  longitude: unknown;
  statusUpdatedAt: Date;
  updatedAt: Date;
  typeOfCrane: { name: string };
  state: { name: string };
  vendor: { id: string; name: string; onboardingStatus: string };
};

function num(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** The one capacity tolerance used by every Find cranes best-fit decision. */
export const BEST_FIT_CAPACITY_TOLERANCE_T = 50;

export function bestFitCapacityRange(required: number): { min: number; max: number } {
  return {
    min: Math.max(0, required - BEST_FIT_CAPACITY_TOLERANCE_T),
    max: required + BEST_FIT_CAPACITY_TOLERANCE_T,
  };
}

export function withinBestFitCapacity(required: number, capacity: number): boolean {
  const range = bestFitCapacityRange(required);
  return capacity >= range.min && capacity <= range.max;
}

interface RankableCrane {
  capacityT: number;
  distanceKm: number | null;
  vendorName?: string;
}

function compareRankDistance(a: RankableCrane, b: RankableCrane): number {
  const x = a.distanceKm;
  const y = b.distanceKm;
  if (x === y) return 0;
  if (x === null) return 1;
  if (y === null) return -1;
  return x - y;
}

/**
 * The one best-fit order: exact capacity first, then the closest capacity;
 * an adequate crane leads an equally distant under-capacity one. Distance and
 * vendor name only make an otherwise identical pair deterministic.
 */
export function compareBestFitCapacity(
  a: RankableCrane,
  b: RankableCrane,
  required: number,
): number {
  const tier = (crane: RankableCrane) =>
    crane.capacityT === required ? 0 : crane.capacityT > required ? 1 : 2;
  const tierDiff = tier(a) - tier(b);
  if (tierDiff !== 0) return tierDiff;
  const gapDiff = Math.abs(a.capacityT - required) - Math.abs(b.capacityT - required);
  if (gapDiff !== 0) return gapDiff;
  return compareRankDistance(a, b) || (a.vendorName ?? "").localeCompare(b.vendorName ?? "");
}

/** The user-facing summary shown with the Find cranes list. */
export function recommendationCapacitySummary(required: number): string {
  return `Cranes of the exact type within ${BEST_FIT_CAPACITY_TOLERANCE_T} t of ${required} t, free for the whole hire window`;
}

/** Whole days since the crane's status or location last moved (brief 6.5). */
function daysSince(date: Date): number {
  return Math.max(
    0,
    Math.floor((Date.now() - date.getTime()) / (24 * 60 * 60 * 1000)),
  );
}

/**
 * The RFQ fields the picker reads. Declared structurally rather than as a
 * Prisma payload type so the caller can pass a projection without carrying
 * every column of `rfqs` into this file.
 */
export interface CandidateRfq {
  id: string;
  craneType: string;
  capacityT: unknown;
  requiredStartDate: Date;
  /** Brief B3: the window whose overlapping reservations disqualify a crane. */
  durationValue: unknown;
  durationUnit: DurationUnit;
  startDateTbc?: boolean;
  workingDaysPerMonth?: number | null;
  siteLocation: string;
  siteStateCode: string;
  siteLatitude: unknown;
  siteLongitude: unknown;
  site: { name: string };
}

/**
 * Matching cranes for an RFQ or a Find cranes recommendation, grouped by vendor.
 * The RFQ picker orders by distance; Find cranes orders by capacity fit and lets
 * the screen reorder that same set by distance.
 *
 * The two buckets are the brief's: cranes with coordinates are ranked, and
 * cranes without are listed separately as "location unverified" rather than
 * being pushed to the bottom of a ranking they cannot participate in. Dropping
 * them would be worse — an unlocated crane is still a crane that can do the job.
 */
export async function candidatesForRfq(
  rfq: CandidateRfq,
  options: { mode?: CandidateMode; availableOnly?: boolean } = {},
): Promise<CandidateList> {
  const settings = await getSettings();
  const required = num(rfq.capacityT) ?? 0;
  const tbc = rfq.startDateTbc === true;
  const mode: CandidateMode = options.mode ?? "technical";
  // `availableOnly` is the shared recommendation switch. Both Find cranes and
  // the RFQ Vendors tab ask for a crane that is free for the whole hire window
  // and inside the best-fit capacity band; only the presentation differs.
  const availableOnly = options.availableOnly === true;
  const bestFit = availableOnly && num(rfq.capacityT) !== null;
  const bestFitRange = bestFit ? bestFitCapacityRange(required) : null;

  let rows = (await prisma.crane.findMany({
    where: {
      isActive: true,
      typeOfCraneCode: rfq.craneType,
      // Both recommendation surfaces get the full best-fit set: the exact type,
      // capacity within 50 t either way, and free for the whole hire window.
      // Nearest/Farthest reorder this set on screen; they do not widen it.
      capacityT: bestFitRange
        ? { gte: bestFitRange.min, lte: bestFitRange.max }
        : mode === "distance"
          ? undefined
          : { gte: required },
      vendor: {
        onboardingStatus: OnboardingStatus.APPROVED,
      },
      // Recommendations offer only AVAILABLE cranes. The fall-back path (a
      // caller that opts out of `availableOnly`) also carries informational
      // MOB/DEMOB states and RESERVED cranes released before the start date.
      //
      // RESERVED with a null available_from is *excluded*, not admitted. The form
      // requires the date (brief 6.1) and the fleet service refuses to write a
      // RESERVED crane without one, so such a row can only be legacy data or a
      // direct database write — but it can exist, and admitting it would offer
      // sales a crane whose release date nobody knows. An RFQ sent on that
      // assumption is an RFQ that collapses after the vendor has already quoted.
      //
      // It is dropped rather than parked in "unverified": that bucket means
      // "location unverified" (brief 6.9), and reusing it for an availability
      // problem would mislabel why the crane is unusable.
      OR: [
        {
          currentStatus: {
            in: availableOnly
              ? [CraneStatus.AVAILABLE]
              : [...AVAILABLE_LIKE_STATUSES],
          },
        },
        ...(availableOnly
          ? []
          : [
              tbc
                ? { currentStatus: { in: [...BUSY_STATUSES] } }
                : {
                    currentStatus: { in: [...BUSY_STATUSES] },
                    availableFrom: { lte: rfq.requiredStartDate },
                  },
            ]),
      ],
    },
    select: CANDIDATE_SELECT,
  })) as unknown as CandidateRow[];

  // Brief B3: the booking that disqualifies a crane is an overlapping ACTIVE
  // reservation, not a stored Booked/Hired status. Filtered in one extra query
  // for the whole set rather than per crane. A TBC start date has no window to
  // overlap, so nothing is filtered (brief C3 threads the notice through).
  const window = reservationWindowForRfq(rfq);
  if (window && rows.length > 0) {
    const conflicts = await prisma.reservation.findMany({
      where: {
        status: ReservationStatus.ACTIVE,
        craneId: { in: rows.map((r) => r.id) },
        startDate: { lte: window.end },
        endDate: { gte: window.start },
      },
      select: { craneId: true },
    });
    const busy = new Set(conflicts.map((c) => c.craneId));
    rows = rows.filter((row) => !busy.has(row.id));
  }

  // One resolver for every distance surface: confirmed pin, provider geocode,
  // then real city/state anchors. The estimate stays in memory and rows carry
  // the approximate flag so the UI can keep the ≈ marker on the number itself.
  const siteAnchor = await resolveSiteAnchor(rfq);
  const siteLat = siteAnchor?.point.lat ?? null;
  const siteLng = siteAnchor?.point.lng ?? null;
  const siteApproximate = siteAnchor?.approximate ?? false;
  const siteUnverified = siteLat === null || siteLng === null;

  const located: CandidateRow[] = [];
  const unverified: CandidateRow[] = [];
  for (const row of rows) {
    if (num(row.latitude) === null || num(row.longitude) === null)
      unverified.push(row);
    else located.push(row);
  }

  // One destination, many origins; only worth measuring when the site is placeable.
  const measured = new Map<string, Distance | null>();
  if (!siteUnverified) {
    const results = await distancesFrom(
      { lat: siteLat as number, lng: siteLng as number },
      located.map((r) => ({
        lat: num(r.latitude) as number,
        lng: num(r.longitude) as number,
      })),
    );
    located.forEach((row, i) => measured.set(row.id, results[i] ?? null));
  }

  const shape = (
    row: CandidateRow,
    distance: Distance | null,
  ): CandidateCrane => {
    const days = daysSince(row.statusUpdatedAt);
    return {
      craneId: row.id,
      vendorId: row.vendorId,
      vendorName: row.vendor.name,
      typeOfCraneCode: row.typeOfCraneCode,
      typeOfCraneName: row.typeOfCrane.name,
      capacityT: num(row.capacityT) ?? 0,
      belowRequiredCapacity: (num(row.capacityT) ?? 0) < required,
      make: row.make,
      model: row.model,
      serialRegistrationNo: row.serialRegistrationNo,
      yom: row.yom,
      currentStatus: row.currentStatus,
      currentLocation: row.currentLocation,
      stateCode: row.stateCode,
      stateName: row.state.name,
      availableFrom: row.availableFrom ? row.availableFrom.toISOString() : null,
      loadChartFileName: row.loadChartFileName,
      mainBoomM: num(row.mainBoomM),
      fixedJibM: num(row.fixedJibM),
      luffingJibM: num(row.luffingJibM),
      windJibM: num(row.windJibM),
      ownershipType: row.ownershipType as OwnershipType,
      availableInTime:
        tbc ||
        !isBusyStatus(row.currentStatus) ||
        (row.availableFrom !== null &&
          row.availableFrom.getTime() <= rfq.requiredStartDate.getTime()),
      latitude: num(row.latitude),
      longitude: num(row.longitude),
      locationUnverified: false,
      stale: days >= settings.staleFlagDays,
      daysSinceUpdate: days,
      lastUpdatedAt: row.updatedAt.toISOString(),
      locationUpdatedAt: row.statusUpdatedAt.toISOString(),
      distanceKm: distance?.km ?? null,
      distanceMethod: distance?.method ?? null,
      // An approximate site anchor stays approximate even if the router replies:
      // the road is real, but its starting point is only the city/state.
      distanceApproximate: (distance?.approximate ?? false) || siteApproximate,
    };
  };

  const locatedCranes = located.map((row) =>
    shape(row, measured.get(row.id) ?? null),
  );

  const notices: string[] = [];
  if (tbc) {
    notices.push(
      availableOnly
        ? "The start date is to be confirmed, so only cranes currently available are shown."
        : "The start date is to be confirmed, so cranes are not checked against the work dates. Confirm availability with each vendor before committing.",
    );
  }
  // Both recommendation surfaces lead with the same capacity fit and use
  // distance only to break an identical pair. Nearest/Farthest reorder this
  // same server-owned set on screen. Nulls always sort last.
  locatedCranes.sort((a, b) => {
    if (bestFit) return compareBestFitCapacity(a, b, required);
    if (mode === "technical" && a.capacityT !== b.capacityT) {
      return a.capacityT - b.capacityT;
    }
    if (a.distanceKm === null && b.distanceKm === null)
      return a.capacityT - b.capacityT;
    if (a.distanceKm === null) return 1;
    if (b.distanceKm === null) return -1;
    return a.distanceKm - b.distanceKm;
  });

  // A crane with no saved pin is measured from its place name, like the route
  // card does when it is clicked. It stays flagged unverified.
  const estimated = siteUnverified
    ? []
    : await distancesToPlaces(
        { lat: siteLat as number, lng: siteLng as number },
        unverified.map((row) => ({ location: row.currentLocation, state: row.state.name })),
      );
  const unverifiedCranes: CandidateCrane[] = unverified.map((row, index) => {
    const days = daysSince(row.statusUpdatedAt);
    return {
      ...shape(row, estimated[index] ?? null),
      locationUnverified: true,
      stale: days >= settings.staleFlagDays,
      daysSinceUpdate: days,
    };
  });
  if (bestFit) unverifiedCranes.sort((a, b) => compareBestFitCapacity(a, b, required));

  // Group by vendor, keeping the global best-fit order inside each group.
  const groups = new Map<string, CandidateGroup>();
  for (const crane of locatedCranes) {
    let group = groups.get(crane.vendorId);
    if (!group) {
      group = {
        vendorId: crane.vendorId,
        vendorName: crane.vendorName,
        nearestKm: null,
        distanceMethod: null,
        distanceApproximate: false,
        cranes: [],
      };
      groups.set(crane.vendorId, group);
    }
    group.cranes.push(crane);
  }
  // A vendor card's "nearest" figure is its closest crane, not its first one:
  // in Find cranes the list leads with capacity fit, so the first crane is the
  // best fit, not necessarily the nearest.
  for (const group of groups.values()) {
    const nearest = group.cranes.reduce<CandidateCrane | null>(
      (best, crane) =>
        crane.distanceKm !== null &&
        (best === null || (best.distanceKm ?? Infinity) > crane.distanceKm)
          ? crane
          : best,
      null,
    );
    group.nearestKm = nearest?.distanceKm ?? null;
    group.distanceMethod = nearest?.distanceMethod ?? null;
    group.distanceApproximate = nearest?.distanceApproximate ?? false;
  }

  return {
    mode,
    site: {
      siteLocation: rfq.siteLocation,
      stateCode: rfq.siteStateCode,
      stateName: rfq.site.name,
      latitude: siteLat,
      longitude: siteLng,
      locationUnverified: siteUnverified,
    },
    distancesAvailable: !siteUnverified,
    located: [...groups.values()].sort((a, b) => {
      // Vendor groups follow the best-fit crane that leads them.
      if (bestFit || mode === "technical") {
        const ac = a.cranes[0];
        const bc = b.cranes[0];
        if (ac && bc) {
          const byLead = bestFit
            ? compareBestFitCapacity(ac, bc, required)
            : (ac.capacityT - bc.capacityT ||
              compareRankDistance(ac, bc) ||
              ac.vendorName.localeCompare(bc.vendorName));
          if (byLead !== 0) return byLead;
        }
      }
      if (a.nearestKm === null && b.nearestKm === null)
        return a.vendorName.localeCompare(b.vendorName);
      if (a.nearestKm === null) return 1;
      if (b.nearestKm === null) return -1;
      return a.nearestKm - b.nearestKm;
    }),
    unverified: unverifiedCranes,
    capacityMatch: bestFit ? "best_fit" : mode === "distance" ? "none" : "gte",
    capacitySummary: bestFit
      ? recommendationCapacitySummary(required)
      : mode === "distance"
        ? `Cranes of this type at any capacity, nearest first — ${required} t is the requirement, not a filter`
        : `Cranes of this type that meet ${required} t, smallest first`,
    startDateTbc: tbc,
    notice: notices.length > 0 ? notices.join(" ") : null,
  };
}
