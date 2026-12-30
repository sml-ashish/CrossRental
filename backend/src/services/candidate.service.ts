import { prisma } from "../lib/database";
import { isAvailableStatus, AVAILABLE_FROM_STATUSES } from "../lib/craneStatus";
import { formatCapacityT } from "../lib/emailFormat";
import { distancesFrom, distancesToPlaces, type Distance } from "./distance.service";
import { resolveSiteAnchor } from "./site-anchor.service";
import { getSettings } from "../utils/settings";
import { reservationWindowForRfq, activeReservationsByCrane, effectiveCraneStatus } from "./reservations.service";
import {
  ReservationStatus,
  OnboardingStatus,
  CraneStatus,
} from "../generated/prisma/client";
import type { DurationUnit, Prisma } from "../generated/prisma/client";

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
 * type, a capacity of at least (required − 50 t), and free for the whole hire
 * window. There is no upper bound — a bigger crane can always do the job.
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
  /** The RFQ's required tonnage, so a below-capacity label can name the gap. */
  requiredCapacityT: number | null;
  make: string;
  model: string;
  /** The crane's equipment / serial registration number. */
  serialRegistrationNo: string;
  craneCode: string;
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
  craneCode: true,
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
  craneCode: string;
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

/**
 * A crane is a "best fit" when its capacity is at least (required − 50 T).
 * There is no upper bound: a bigger crane can always do the job.
 */
export function bestFitCapacityRange(required: number): { min: number } {
  return { min: Math.max(0, required - BEST_FIT_CAPACITY_TOLERANCE_T) };
}

export function withinBestFitCapacity(required: number, capacity: number): boolean {
  return capacity >= bestFitCapacityRange(required).min;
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
  return `Cranes of the exact type within ${formatCapacityT(BEST_FIT_CAPACITY_TOLERANCE_T)} of ${formatCapacityT(required)}, free for the whole hire window`;
}

/** Whole days since the crane's status or location last moved (brief 6.5). */
export function daysSince(date: Date): number {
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

export interface CandidateMatchOptions {
  mode?: CandidateMode;
  availableOnly?: boolean;
  /** Scope the match to a single vendor's cranes. */
  vendorId?: string;
}

/** The RFQ fields that decide which cranes match (no site/distance needed). */
export type CandidateMatchRfq = Pick<
  CandidateRfq,
  "craneType" | "capacityT" | "requiredStartDate" | "durationValue" | "durationUnit" | "startDateTbc"
>;

interface CandidateQuery {
  required: number;
  tbc: boolean;
  mode: CandidateMode;
  availableOnly: boolean;
  bestFit: boolean;
}

function candidateQuery(rfq: CandidateMatchRfq, options: CandidateMatchOptions): CandidateQuery {
  const required = num(rfq.capacityT) ?? 0;
  const tbc = rfq.startDateTbc === true;
  const mode: CandidateMode = options.mode ?? "technical";
  const availableOnly = options.availableOnly === true;
  const bestFit = availableOnly && num(rfq.capacityT) !== null;
  return { required, tbc, mode, availableOnly, bestFit };
}

function candidateWhere(
  rfq: CandidateMatchRfq,
  q: CandidateQuery,
  vendorId?: string,
): Prisma.CraneWhereInput {
  // The one capacity rule shared by every matching screen: the best-fit band
  // (±50 t) around the required tonnage. When no capacity is required, any
  // tonnage of the exact type matches.
  const capacityBand =
    num(rfq.capacityT) !== null ? bestFitCapacityRange(q.required) : null;
  return {
    isActive: true,
    typeOfCraneCode: rfq.craneType,
    ...(vendorId ? { vendorId } : {}),
    // Best fit: capacity ≥ required − 50 T, no upper bound.
    ...(capacityBand ? { capacityT: { gte: capacityBand.min } } : {}),
    vendor: { onboardingStatus: OnboardingStatus.APPROVED },
    // The one availability rule shared by every matching screen (same as
    // discovery): the crane is AVAILABLE now, or carries a dated status and
    // is free by the required start date. A TBC start date has no window to
    // prove against, so only AVAILABLE cranes qualify. Overlapping ACTIVE
    // reservations are removed afterwards in selectMatchingCraneRows.
    OR: q.tbc
      ? [{ currentStatus: CraneStatus.AVAILABLE }]
      : [
          { currentStatus: CraneStatus.AVAILABLE },
          {
            currentStatus: { in: [...AVAILABLE_FROM_STATUSES] },
            availableFrom: { lte: rfq.requiredStartDate },
          },
        ],
  };
}

/**
 * The single matching service: exact type, the shared capacity rule, approved
 * vendors (optionally scoped to one vendor), minus cranes with an overlapping
 * ACTIVE reservation for the hire window. Count-only callers (the enquiry
 * banner, the vendor inbox) use this so they never resolve distances or
 * geocodes — just the matching set itself.
 */
export async function selectMatchingCraneRows(
  rfq: CandidateMatchRfq,
  options: CandidateMatchOptions = {},
): Promise<CandidateRow[]> {
  const q = candidateQuery(rfq, options);
  let rows = (await prisma.crane.findMany({
    where: candidateWhere(rfq, q, options.vendorId),
    select: CANDIDATE_SELECT,
  })) as unknown as CandidateRow[];

  // Brief B3: an overlapping ACTIVE reservation disqualifies a crane; a TBC
  // start date has no window to overlap, so nothing is filtered.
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
  return rows;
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
  options: CandidateMatchOptions = {},
): Promise<CandidateList> {
  const settings = await getSettings();
  const { required, tbc, mode, availableOnly, bestFit } = candidateQuery(rfq, options);
  // The matching set comes from the single shared selection (no distances here).
  const rows = await selectMatchingCraneRows(rfq, options);
  // The status each card reads is derived from the crane's reservations.
  const reservationMap = await activeReservationsByCrane(rows.map((row) => row.id));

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
      requiredCapacityT: Number.isFinite(required) && required > 0 ? required : null,
      make: row.make,
      model: row.model,
      serialRegistrationNo: row.serialRegistrationNo,
      craneCode: row.craneCode,
      yom: row.yom,
      currentStatus: effectiveCraneStatus(row, reservationMap.get(row.id) ?? [], new Date()),
      currentLocation: row.currentLocation,
      stateCode: row.stateCode,
      stateName: row.state.name,
      availableFrom: row.availableFrom ? row.availableFrom.toISOString() : null,
      loadChartFileName: row.loadChartFileName,
      mainBoomM: num(row.mainBoomM),
      fixedJibM: num(row.fixedJibM),
      luffingJibM: num(row.luffingJibM),
      windJibM: num(row.windJibM),
      availableInTime:
        tbc ||
        isAvailableStatus(row.currentStatus) ||
        (AVAILABLE_FROM_STATUSES.includes(
          row.currentStatus as (typeof AVAILABLE_FROM_STATUSES)[number],
        ) &&
          row.availableFrom !== null &&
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
      "The start date is to be confirmed, so only cranes currently available are shown.",
    );
  }
  // Both recommendation surfaces lead with the same capacity fit and use
  // distance only to break an identical pair. Nearest/Farthest reorder this
  // same server-owned set on screen. Nulls always sort last.
  // A stale record (not confirmed for staleFlagDays or more) always ranks
  // below a fresh one, whatever its capacity or distance: an unconfirmed
  // crane must not look like the best offer.
  locatedCranes.sort((a, b) => {
    if (a.stale !== b.stale) return a.stale ? 1 : -1;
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
  if (bestFit) {
    unverifiedCranes.sort((a, b) => {
      if (a.stale !== b.stale) return a.stale ? 1 : -1;
      return compareBestFitCapacity(a, b, required);
    });
  } else {
    unverifiedCranes.sort((a, b) => {
      if (a.stale !== b.stale) return a.stale ? 1 : -1;
      return a.capacityT - b.capacityT;
    });
  }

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
      // Vendor groups follow the best-fit crane that leads them; a group led
      // by a stale crane ranks below one led by a fresh crane.
      if (bestFit || mode === "technical") {
        const ac = a.cranes[0];
        const bc = b.cranes[0];
        if (ac && bc) {
          if (ac.stale !== bc.stale) return ac.stale ? 1 : -1;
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
        ? `Cranes of this type at any capacity, nearest first — ${formatCapacityT(required)} is the requirement, not a filter`
        : `Cranes of this type that meet ${formatCapacityT(required)}, smallest first`,
    startDateTbc: tbc,
    notice: notices.length > 0 ? notices.join(" ") : null,
  };
}
