import { prisma } from "../lib/database";
import { AppError } from "../middleware/errorHandler";
import { getGeoProvider, tryGeocode } from "../lib/geo";
import {
  candidatesForRfq,
  compareBestFitCapacity,
  recommendationCapacitySummary,
  withinBestFitCapacity,
  type CandidateCrane,
  type CandidateMode,
} from "./candidate.service";
import {
  estimateMobilisationCost,
  loadRateTable,
  pickRate,
  type RateRow,
} from "./mobilisationCost.service";
import { distancesFrom, distancesToPlaces, type Distance, type UnpinnedPlace } from "./distance.service";
import { resolveSiteAnchor, type SiteAnchorRfq } from "./site-anchor.service";
import { CraneStatus, DurationUnit, OwnershipType } from "../generated/prisma/client";
import type { Actor } from "./rfq.service";

/**
 * The recommendation engine (BPD 7.1, P2 section 1).
 *
 * **The SML and vendor sets are never merged.** The overview's hard rule is
 * that they stay separate, and here that is enforced by shape rather than by
 * discipline: the result carries a `sml` object and a `vendor` object, and the
 * snapshot stores them in two columns. A mapper cannot accidentally interleave
 * them because there is nowhere for the interleaving to live.
 *
 * **SML has no crane fleet** (open item 2, resolved by the owner). So the SML
 * set is always empty of cranes; what it carries is the line's manual internal
 * check outcome. The section exists rather than being dropped so the two-set
 * contract survives if an SML fleet ever appears.
 *
 * **Every evaluation is snapshotted.** A result is stored at evaluation time
 * and never recomputed in place: crane locations move, and sales must be able
 * to see the list they actually acted on. `refresh` writes another row.
 *
 * **Distances run on the provider interface.** That interface is Google when
 * `GEO_PROVIDER=google` (open item 13, resolved) and the stub otherwise, so the
 * numbers are real road distance or synthetic straight-line depending on
 * configuration. The `provider` on the snapshot records which one produced them,
 * so a synthetic figure is never mistaken for a real one later.
 */

/**
 * A recommendation is a shortlist, not the whole fleet: the fifty best cranes.
 * The screen shows ten at a time and lets the person reveal more, so the
 * ranking is computed once and a longer list costs nothing extra to browse.
 */
export const MAX_RECOMMENDED_CRANES = 50;

/** A candidate crane with its cost and warning detail added (P2). */
export interface RecommendedCrane extends CandidateCrane {
  estimatedMobilisationCost: number | null;
  ratePerKm: number | null;
  /** Kept for compatibility; enquiries no longer capture boom or jib lengths. */
  boomWarnings: string[];
}

/** BPD 6.7 participation, derived only from RFQ participation (not performance). */
export interface VendorParticipation {
  invitations: number;
  quoted: number;
  awarded: number;
  /** Quoted as a percentage of invited; null when never invited. */
  responsivenessPct: number | null;
  /** Awarded as a percentage of quoted; null when never quoted. */
  winPct: number | null;
}

export interface RecommendedGroup {
  vendorId: string;
  vendorName: string;
  nearestKm: number | null;
  distanceMethod: string | null;
  distanceApproximate: boolean;
  participation: VendorParticipation | null;
  cranes: RecommendedCrane[];
}

export interface RecommendationSite {
  shipToCity: string;
  stateCode: string;
  stateName: string;
  latitude: number | null;
  longitude: number | null;
  locationUnverified: boolean;
}

export interface RecommendationResult {
  lineId: string;
  /** Null only for a result built before it was persisted. */
  snapshotId: string | null;
  trigger: string;
  evaluatedAt: string;
  provider: string | null;
  site: RecommendationSite;
  distancesAvailable: boolean;
  startDateTbc: boolean;
  capacitySummary: string;
  notice: string | null;
  sml: {
    ownership: OwnershipType;
    /** SML has no crane fleet; this is always empty. */
    cranes: RecommendedCrane[];
    /** The manual internal availability check recorded on the line, if any. */
    internalCheck: {
      trailStatus: string;
      closureStatus: string | null;
    } | null;
  };
  vendor: {
    ownership: OwnershipType;
    groups: RecommendedGroup[];
    unverified: RecommendedCrane[];
  };
}

export interface SnapshotSummary {
  id: string;
  trigger: string;
  evaluatedAt: string;
  provider: string | null;
  /** Counts for the history list without reading every snapshot in full. */
  vendorCraneCount: number;
}

interface LineForRecommendation {
  id: string;
  craneTypeCode: string | null;
  capacityT: unknown;
  requiredStartDate: Date | null;
  startDateTbc: boolean;
  durationValue: unknown;
  durationUnit: DurationUnit | null;
  workingDaysPerMonth: number | null;
  trailStatus: string;
  closureStatus: string | null;
  enquiry: {
    shipToCity: string;
    siteStateCode: string;
    siteState: { name: string } | null;
  };
}

const LINE_FOR_RECOMMENDATION = {
  id: true,
  craneTypeCode: true,
  capacityT: true,
  requiredStartDate: true,
  durationValue: true,
  durationUnit: true,
  workingDaysPerMonth: true,
  trailStatus: true,
  closureStatus: true,
  enquiry: {
    select: {
      shipToCity: true,
      siteStateCode: true,
      siteState: { select: { name: true } },
    },
  },
} as const;

function num(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function assertInternal(actor: Actor): void {
  if (actor.role !== "admin_user" && actor.role !== "sales_user") {
    throw AppError.forbidden("Only SML staff can run recommendations");
  }
}

/**
 * Place the job site from the enquiry's ship-to city and state.
 *
 * The enquiry holds no pin: coordinates belong to the RFQ or the snapshot. A
 * provider failure is not fatal — the brief has cranes saved with an unverified
 * location — so a failed lookup leaves the coordinates null and the distances
 * simply unavailable. The stub always succeeds, and its point is deterministic
 * for a given place.
 */
async function ensureSitePin(line: LineForRecommendation): Promise<{
  latitude: number | null;
  longitude: number | null;
  locationUnverified: boolean;
}> {
  const result = await tryGeocode({
    location: line.enquiry.shipToCity,
    state: line.enquiry.siteState?.name ?? line.enquiry.siteStateCode,
  });

  if (!result.ok) {
    return { latitude: null, longitude: null, locationUnverified: true };
  }

  return { latitude: result.point.lat, longitude: result.point.lng, locationUnverified: false };
}

/**
 * BPD 6.7 participation for each vendor, from RFQs only (never performance).
 * Exported so the vendor detail screen (P4) reads the same numbers the
 * recommendation engine shows, rather than computing a second version.
 */
export async function participationByVendor(
  vendorIds: string[],
): Promise<Map<string, VendorParticipation>> {
  const map = new Map<string, VendorParticipation>();
  if (vendorIds.length === 0) return map;

  const [threads, awarded] = await Promise.all([
    prisma.quoteThread.findMany({
      where: { vendorId: { in: vendorIds } },
      select: {
        vendorId: true,
        _count: { select: { quotations: true } },
      },
    }),
    prisma.quotation.findMany({
      where: { vendorId: { in: vendorIds }, status: "AWARDED" },
      select: { vendorId: true },
    }),
  ]);

  for (const vendorId of vendorIds) {
    map.set(vendorId, {
      invitations: 0,
      quoted: 0,
      awarded: 0,
      responsivenessPct: null,
      winPct: null,
    });
  }
  for (const thread of threads) {
    const entry = map.get(thread.vendorId);
    if (!entry) continue;
    entry.invitations += 1;
    if (thread._count.quotations > 0) entry.quoted += 1;
  }
  for (const quotation of awarded) {
    const entry = map.get(quotation.vendorId);
    if (entry) entry.awarded += 1;
  }
  for (const entry of map.values()) {
    entry.responsivenessPct =
      entry.invitations > 0 ? Math.round((entry.quoted / entry.invitations) * 100) : null;
    entry.winPct = entry.quoted > 0 ? Math.round((entry.awarded / entry.quoted) * 100) : null;
  }
  return map;
}

/**
 * Keep only the top `MAX_RECOMMENDED_CRANES` cranes, in the order the candidate
 * service produced.
 *
 * The list is already in best-fit order (exact type, capacity within 50 t,
 * free for the whole hire window), so slicing the flattened order is the
 * shortlist. Groups are trimmed rather than dropped whole: a vendor whose fourth
 * crane falls past the cut keeps the cranes above it. Unlocated cranes fill any
 * places left over.
 */
function limitRecommendation(
  groups: RecommendedGroup[],
  unverified: RecommendedCrane[],
): { groups: RecommendedGroup[]; unverified: RecommendedCrane[] } {
  let remaining = MAX_RECOMMENDED_CRANES;
  const kept: RecommendedGroup[] = [];
  for (const group of groups) {
    if (remaining <= 0) break;
    const cranes = group.cranes.slice(0, remaining);
    if (cranes.length === 0) continue;
    remaining -= cranes.length;
    kept.push({ ...group, cranes });
  }
  return {
    groups: kept,
    unverified: unverified.slice(0, Math.max(0, remaining)),
  };
}

/**
 * Build a recommendation result. Does not persist it — `evaluateAndStore` is
 * the writer, and `refreshRecommendations` calls both.
 */
async function buildRecommendation(
  line: LineForRecommendation,
  options: { mode?: CandidateMode } = {},
): Promise<Omit<RecommendationResult, "snapshotId" | "evaluatedAt" | "lineId">> {
  const smlInternalCheck = {
    trailStatus: line.trailStatus,
    closureStatus: line.closureStatus,
  };

  const emptySml = {
    ownership: OwnershipType.SML,
    cranes: [] as RecommendedCrane[],
    internalCheck: smlInternalCheck,
  };

  const pin = await ensureSitePin(line);

  // Without a type and capacity there is nothing to match. Return an empty
  // vendor set rather than a 400: the workspace shows "needs a type and
  // capacity" from this result, not an error.
  if (!line.craneTypeCode || num(line.capacityT) === null) {
    return {
      trigger: "initial",
      provider: getGeoProvider().name,
      site: {
        shipToCity: line.enquiry.shipToCity,
        stateCode: line.enquiry.siteStateCode,
        stateName: line.enquiry.siteState?.name ?? "",
        latitude: pin.latitude,
        longitude: pin.longitude,
        locationUnverified: pin.locationUnverified,
      },
      distancesAvailable: false,
      startDateTbc: line.requiredStartDate === null,
      capacitySummary: "Cranes matching this requirement",
      notice: "This line needs a crane type and capacity before candidates can be matched.",
      sml: emptySml,
      vendor: { ownership: OwnershipType.VENDOR, groups: [], unverified: [] },
    };
  }

  const candidates = await candidatesForRfq({
    id: line.id,
    craneType: line.craneTypeCode,
    capacityT: line.capacityT,
    requiredStartDate: line.requiredStartDate ?? new Date(),
    durationValue: line.durationValue ?? 1,
    durationUnit: line.durationUnit ?? DurationUnit.DAYS,
    startDateTbc: line.requiredStartDate === null,
    workingDaysPerMonth: line.workingDaysPerMonth,
    siteLocation: line.enquiry.shipToCity,
    siteStateCode: line.enquiry.siteStateCode,
    siteLatitude: pin.latitude,
    siteLongitude: pin.longitude,
    site: line.enquiry.siteState ?? { name: "" },
  }, { mode: options.mode, availableOnly: true });

  const rates = await loadRateTable();

  const enrich = (crane: CandidateCrane): RecommendedCrane => {
    const ratePerKm =
      crane.distanceKm === null
        ? null
        : pickRate(rates, {
            craneTypeCode: crane.typeOfCraneCode,
            capacityT: crane.capacityT,
            ownershipType: crane.ownershipType,
          });
    return {
      ...crane,
      ratePerKm,
      estimatedMobilisationCost:
        crane.distanceKm !== null && ratePerKm !== null
          ? estimateMobilisationCost(crane.distanceKm, ratePerKm)
          : null,
      boomWarnings: [],
    };
  };

  const vendorIds = candidates.located.map((group) => group.vendorId);
  const participation = await participationByVendor(vendorIds);

  const groups: RecommendedGroup[] = candidates.located.map((group) => ({
    vendorId: group.vendorId,
    vendorName: group.vendorName,
    nearestKm: group.nearestKm,
    distanceMethod: group.distanceMethod,
    distanceApproximate: group.distanceApproximate,
    participation: participation.get(group.vendorId) ?? null,
    cranes: group.cranes.map(enrich),
  }));

  const shortlist = limitRecommendation(groups, candidates.unverified.map(enrich));

  return {
    trigger: "initial",
    provider: getGeoProvider().name,
    site: {
      shipToCity: candidates.site.siteLocation,
      stateCode: candidates.site.stateCode,
      stateName: candidates.site.stateName,
      latitude: candidates.site.latitude,
      longitude: candidates.site.longitude,
      locationUnverified: candidates.site.locationUnverified,
    },
    distancesAvailable: candidates.distancesAvailable,
    startDateTbc: candidates.startDateTbc,
    capacitySummary: candidates.capacitySummary,
    notice: candidates.notice,
    sml: emptySml,
    vendor: {
      ownership: OwnershipType.VENDOR,
      groups: shortlist.groups,
      unverified: shortlist.unverified,
    },
  };
}

/** The only statuses Find cranes offers, applied to fresh and stored lists. */
const RECOMMENDED_STATUSES = new Set<string>([CraneStatus.AVAILABLE]);

/**
 * Re-apply the best-fit rule to a stored list. Old snapshots can predate the
 * full-window check, the 50 t band or the capacity-first order, so a read must
 * not replay a shortlist that no longer satisfies today's rule.
 */
function applyBestFitRule(
  groups: RecommendedGroup[],
  unverified: RecommendedCrane[],
  requiredT: number | null,
): { groups: RecommendedGroup[]; unverified: RecommendedCrane[] } {
  if (requiredT === null) return { groups: [], unverified: [] };
  const eligible = (crane: RecommendedCrane) =>
    crane.availableInTime &&
    RECOMMENDED_STATUSES.has(crane.currentStatus) &&
    withinBestFitCapacity(requiredT, crane.capacityT);
  const ordered = (cranes: RecommendedCrane[]) =>
    [...cranes].sort((a, b) => compareBestFitCapacity(a, b, requiredT));
  const keptGroups = groups
    .map((group) => ({ ...group, cranes: ordered(group.cranes.filter(eligible)) }))
    .filter((group) => group.cranes.length > 0)
    .sort((a, b) =>
      compareBestFitCapacity(a.cranes[0] as RecommendedCrane, b.cranes[0] as RecommendedCrane, requiredT),
    );
  return { groups: keptGroups, unverified: ordered(unverified.filter(eligible)) };
}

function fromSnapshot(
  row: {
    id: string;
    trigger: string;
    provider: string | null;
    createdAt: Date;
    enquiryLineId: string;
    site: unknown;
    smlSet: unknown;
    vendorSet: unknown;
  },
  requiredT: number | null,
): RecommendationResult {
  const vendorSet = row.vendorSet as {
    groups: RecommendedGroup[];
    unverified: RecommendedCrane[];
    distancesAvailable: boolean;
    startDateTbc: boolean;
    notice: string | null;
  };
  const smlSet = row.smlSet as RecommendationResult["sml"];
  const bestFit = applyBestFitRule(
    vendorSet.groups ?? [],
    vendorSet.unverified ?? [],
    requiredT,
  );
  // Old snapshots may predate the ten-crane cap; the screen still shows a
  // shortlist, so the read applies the same rule as a fresh evaluation.
  const shortlist = limitRecommendation(bestFit.groups, bestFit.unverified);
  return {
    lineId: row.enquiryLineId,
    snapshotId: row.id,
    trigger: row.trigger,
    evaluatedAt: row.createdAt.toISOString(),
    provider: row.provider,
    site: row.site as RecommendationSite,
    distancesAvailable: vendorSet.distancesAvailable,
    startDateTbc: vendorSet.startDateTbc,
    // Derived from the line, not read from the snapshot, so an old snapshot's
    // retired capacity-rule wording can never reach the screen.
    capacitySummary:
      requiredT === null
        ? "Cranes matching this requirement"
        : recommendationCapacitySummary(requiredT),
    notice: vendorSet.notice,
    sml: smlSet,
    vendor: {
      ownership: OwnershipType.VENDOR,
      groups: shortlist.groups,
      unverified: shortlist.unverified,
    },
  };
}

/**
 * Older snapshots predate the equipment number on a recommendation. Read it
 * from the crane record so the request window can show the same number for a
 * stored shortlist as for a freshly evaluated one.
 */
async function withEquipmentNumbers(
  result: RecommendationResult,
): Promise<RecommendationResult> {
  type Row = RecommendedCrane & { serialRegistrationNo?: string | null };
  const cranes = [
    ...result.sml.cranes,
    ...result.vendor.groups.flatMap((group) => group.cranes),
    ...result.vendor.unverified,
  ] as Row[];
  const missing = [...new Set(cranes.filter((crane) => !crane.serialRegistrationNo).map((crane) => crane.craneId))];
  if (missing.length === 0) return result;

  const rows = await prisma.crane.findMany({
    where: { id: { in: missing } },
    select: { id: true, serialRegistrationNo: true },
  });
  const byId = new Map(rows.map((row) => [row.id, row.serialRegistrationNo]));
  for (const crane of cranes) {
    if (!crane.serialRegistrationNo) {
      crane.serialRegistrationNo = byId.get(crane.craneId) ?? "";
    }
  }
  return result;
}

/** The most recent stored snapshot for a line, or null when none exists. */
export async function getLatestRecommendation(
  lineId: string,
): Promise<RecommendationResult | null> {
  const [row, line] = await Promise.all([
    prisma.recommendationSnapshot.findFirst({
      where: { enquiryLineId: lineId },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        trigger: true,
        provider: true,
        createdAt: true,
        enquiryLineId: true,
        site: true,
        smlSet: true,
        vendorSet: true,
      },
    }),
    prisma.enquiryLineItem.findUnique({
      where: { id: lineId },
      select: { capacityT: true },
    }),
  ]);
  return row ? withEquipmentNumbers(fromSnapshot(row, num(line?.capacityT))) : null;
}

/**
 * How many cranes each line's latest stored snapshot recommends — the same
 * best-fit shortlist the workspace opens on. A line never evaluated is left
 * out (the caller shows it as not checked); nothing is evaluated here, so a
 * list of lines stays one cheap read.
 */
export async function latestMatchCounts(
  lines: ReadonlyArray<{ id: string; capacityT: number | null }>,
): Promise<Map<string, number>> {
  if (lines.length === 0) return new Map();
  const rows = await prisma.recommendationSnapshot.findMany({
    where: { enquiryLineId: { in: lines.map((line) => line.id) } },
    orderBy: [{ enquiryLineId: "asc" }, { createdAt: "desc" }],
    distinct: ["enquiryLineId"],
    select: { enquiryLineId: true, vendorSet: true },
  });
  const requiredById = new Map(lines.map((line) => [line.id, line.capacityT]));
  const counts = new Map<string, number>();
  for (const row of rows) {
    const vendorSet = row.vendorSet as {
      groups?: RecommendedGroup[];
      unverified?: RecommendedCrane[];
    };
    const bestFit = applyBestFitRule(
      vendorSet.groups ?? [],
      vendorSet.unverified ?? [],
      requiredById.get(row.enquiryLineId) ?? null,
    );
    const shortlist = limitRecommendation(bestFit.groups, bestFit.unverified);
    counts.set(
      row.enquiryLineId,
      shortlist.groups.reduce((total, group) => total + group.cranes.length, 0) +
        shortlist.unverified.length,
    );
  }
  return counts;
}

export async function listSnapshots(lineId: string): Promise<SnapshotSummary[]> {
  const rows = await prisma.recommendationSnapshot.findMany({
    where: { enquiryLineId: lineId },
    orderBy: { createdAt: "desc" },
    select: { id: true, trigger: true, provider: true, createdAt: true, vendorSet: true },
  });
  return rows.map((row) => {
    const vendorSet = row.vendorSet as { groups?: RecommendedGroup[]; unverified?: unknown[] };
    const groupCranes = (vendorSet.groups ?? []).reduce(
      (total, group) => total + group.cranes.length,
      0,
    );
    return {
      id: row.id,
      trigger: row.trigger,
      evaluatedAt: row.createdAt.toISOString(),
      provider: row.provider,
      vendorCraneCount: groupCranes + (vendorSet.unverified?.length ?? 0),
    };
  });
}

/** Run the engine now and store the result as a new snapshot. */
export async function evaluateAndStore(
  lineId: string,
  actor: Actor,
  trigger: "initial" | "refresh",
): Promise<RecommendationResult> {
  assertInternal(actor);
  const line = (await prisma.enquiryLineItem.findUnique({
    where: { id: lineId },
    select: LINE_FOR_RECOMMENDATION,
  })) as unknown as LineForRecommendation | null;
  if (!line) throw AppError.notFound("That enquiry line does not exist");

  const built = await buildRecommendation(line);

  const row = await prisma.recommendationSnapshot.create({
    data: {
      enquiryLineId: line.id,
      trigger,
      provider: built.provider,
      site: built.site as unknown as object,
      smlSet: built.sml as unknown as object,
      vendorSet: {
        groups: built.vendor.groups,
        unverified: built.vendor.unverified,
        distancesAvailable: built.distancesAvailable,
        startDateTbc: built.startDateTbc,
        notice: built.notice,
      } as unknown as object,
      createdById: actor.id,
    },
    select: {
      id: true,
      trigger: true,
      provider: true,
      createdAt: true,
      enquiryLineId: true,
      site: true,
      smlSet: true,
      vendorSet: true,
    },
  });

  return withEquipmentNumbers(fromSnapshot(row, num(line.capacityT)));
}

/** Latest snapshot, or a fresh one on first look. Used by the workspace. */
export async function getOrEvaluateLatest(
  lineId: string,
  actor: Actor,
): Promise<RecommendationResult> {
  assertInternal(actor);
  const [latest, line] = await Promise.all([
    getLatestRecommendation(lineId),
    prisma.enquiryLineItem.findUnique({ where: { id: lineId }, select: { updatedAt: true } }),
  ]);
  if (latest) {
    // The line was edited after this list was evaluated (crane type, capacity,
    // dates...), so the stored list answers an old question. Evaluate again
    // once; the new snapshot is then newer than the line and is reused.
    if (line && line.updatedAt.getTime() > new Date(latest.evaluatedAt).getTime()) {
      return evaluateAndStore(lineId, actor, "refresh");
    }
    // A snapshot taken while the job site could not be pinned (no geocoder
    // configured yet, or a lookup that failed) keeps showing "no pin" and no
    // distances forever. Retry the pin; only when it now succeeds is the list
    // re-evaluated, so a geocoder that is still down does not add a snapshot on
    // every open.
    const { latitude, longitude } = latest.site;
    if (latitude === null || longitude === null) {
      const pin = await ensureSitePin(await loadLine(lineId));
      if (pin.latitude !== null && pin.longitude !== null) {
        return evaluateAndStore(lineId, actor, "refresh");
      }
    }
    return latest;
  }
  return evaluateAndStore(lineId, actor, "initial");
}

/**
 * Re-measure a stored recommendation against the live site anchor.
 *
 * The snapshot itself stays untouched — it is the list sales acted on — but the
 * list shown today must agree with the route drawn when a crane is clicked.
 * Both now use `resolveSiteAnchor` and the same cached road-distance pipeline,
 * so the number beside a suggestion is the number on the selected card.
 */
async function withLiveDistances(result: RecommendationResult): Promise<RecommendationResult> {
  const line = await loadLine(result.lineId);
  const requiredT = num(line.capacityT);
  const siteSource: SiteAnchorRfq = {
    siteLocation: line.enquiry.shipToCity,
    siteStateCode: line.enquiry.siteStateCode,
    siteLatitude: null,
    siteLongitude: null,
    siteState: line.enquiry.siteState ?? undefined,
  };
  const anchor = await resolveSiteAnchor(siteSource);
  if (!anchor) return result;

  const cranes = [
    ...result.vendor.groups.flatMap((group) => group.cranes),
    ...result.vendor.unverified,
    ...result.sml.cranes,
  ];
  if (cranes.length === 0) return result;

  const rows = (await prisma.crane.findMany({
    where: { id: { in: cranes.map((crane) => crane.craneId) } },
    select: {
      id: true,
      latitude: true,
      longitude: true,
      currentLocation: true,
      pincode: true,
      state: { select: { name: true } },
    },
  })) as Array<{
    id: string;
    latitude: unknown;
    longitude: unknown;
    currentLocation: string;
    pincode: string | null;
    state: { name: string } | null;
  }>;
  const pins = new Map<string, { lat: number; lng: number }>();
  const unpinned: Array<{ id: string; place: UnpinnedPlace }> = [];
  for (const row of rows) {
    const lat = num(row.latitude);
    const lng = num(row.longitude);
    if (lat !== null && lng !== null) pins.set(row.id, { lat, lng });
    else
      unpinned.push({
        id: row.id,
        place: { location: row.currentLocation, state: row.state?.name ?? null, pincode: row.pincode },
      });
  }

  const located = cranes.filter((crane) => pins.has(crane.craneId));
  const measured = await distancesFrom(
    anchor.point,
    located.map((crane) => pins.get(crane.craneId) as { lat: number; lng: number }),
  );
  const measuredById = new Map<string, Distance | null>();
  located.forEach((crane, index) => measuredById.set(crane.craneId, measured[index] ?? null));

  // A crane saved without a pin is measured from its place name, the way the
  // route card does when it is clicked, so the list agrees with the click.
  const estimated = await distancesToPlaces(
    anchor.point,
    unpinned.map((crane) => crane.place),
  );
  unpinned.forEach((crane, index) => {
    if (estimated[index]) measuredById.set(crane.id, estimated[index]);
  });

  const rates = await loadRateTable();
  const apply = (crane: RecommendedCrane): RecommendedCrane => {
    const distance = measuredById.get(crane.craneId) ?? null;
    const ratePerKm = distance
      ? pickRate(rates, {
          craneTypeCode: crane.typeOfCraneCode,
          capacityT: crane.capacityT,
          ownershipType: crane.ownershipType,
        })
      : null;
    return {
      ...crane,
      distanceKm: distance?.km ?? null,
      distanceMethod: distance?.method ?? null,
      distanceApproximate: distance ? distance.approximate || anchor.approximate : false,
      ratePerKm,
      estimatedMobilisationCost:
        distance && ratePerKm ? estimateMobilisationCost(distance.km, ratePerKm) : null,
    };
  };

  const orderCranes = (cranes: RecommendedCrane[]) =>
    requiredT === null
      ? cranes
      : [...cranes].sort((a, b) => compareBestFitCapacity(a, b, requiredT));
  const groups = result.vendor.groups
    .map((group) => {
      const updated = orderCranes(group.cranes.map(apply));
      const nearest = updated
        .filter((crane) => crane.distanceKm !== null)
        .reduce<RecommendedCrane | null>(
          (best, crane) =>
            best === null || (crane.distanceKm as number) < (best.distanceKm as number)
              ? crane
              : best,
          null,
        );
      return {
        ...group,
        cranes: updated,
        nearestKm: nearest?.distanceKm ?? null,
        distanceMethod: nearest?.distanceMethod ?? null,
        distanceApproximate: nearest?.distanceApproximate ?? false,
      };
    })
    .sort((a, b) =>
      requiredT === null
        ? 0
        : compareBestFitCapacity(
            a.cranes[0] as RecommendedCrane,
            b.cranes[0] as RecommendedCrane,
            requiredT,
          ),
    );

  return {
    ...result,
    provider: getGeoProvider().name,
    site: {
      ...result.site,
      latitude: anchor.point.lat,
      longitude: anchor.point.lng,
      locationUnverified: anchor.approximate,
    },
    distancesAvailable: [...measuredById.values()].some((distance) => distance !== null),
    sml: { ...result.sml, cranes: result.sml.cranes.map(apply) },
    vendor: {
      ...result.vendor,
      groups,
      unverified: orderCranes(result.vendor.unverified.map(apply)),
    },
  };
}

async function loadLine(lineId: string): Promise<LineForRecommendation> {
  const line = (await prisma.enquiryLineItem.findUnique({
    where: { id: lineId },
    select: LINE_FOR_RECOMMENDATION,
  })) as unknown as LineForRecommendation | null;
  if (!line) throw AppError.notFound("That enquiry line does not exist");
  return line;
}

/**
 * The list for one mode.
 *
 * `technical` is the stored snapshot, re-checked against today's best-fit rule
 * before display. `distance` asks the same question live ("which of these
 * best-fit cranes is physically nearest?") so it is computed on every read and
 * never snapshotted: storing it would add a second, competing history for the
 * same line.
 */
export async function getRecommendation(
  lineId: string,
  actor: Actor,
  mode: CandidateMode = "technical",
): Promise<RecommendationResult> {
  assertInternal(actor);
  if (mode === "technical") {
    return withLiveDistances(await getOrEvaluateLatest(lineId, actor));
  }

  const line = await loadLine(lineId);
  const built = await buildRecommendation(line, { mode });
  return {
    lineId: line.id,
    snapshotId: null,
    evaluatedAt: new Date().toISOString(),
    ...built,
  };
}
