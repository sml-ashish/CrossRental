import { prisma } from "../lib/database";
import {
  AVAILABLE_LIKE_STATUSES,
  BROWSE_AVAILABILITY_VALUES,
  BUSY_STATUSES,
} from "../lib/craneStatus";
import { AppError } from "../middleware/errorHandler";
import { getGeoProvider, straightLineKm, tryGeocode, type GeoPoint } from "../lib/geo";
import { distancesFrom, type Distance } from "./distance.service";
import { getSettings } from "../utils/settings";
import {
  CraneApprovalStatus,
  CraneStatus,
  ReservationStatus,
  type Prisma,
  type UserRole,
} from "../generated/prisma/client";
import {
  discoveryQuerySchema,
  type DiscoveryQuery,
} from "../validation/discoveryFields";
import {
  calendarQuerySchema,
  type CalendarQuery,
} from "../validation/reservationFields";
import { calendarForCranes, type CalendarView } from "./reservations.service";
import { STATE_CENTRES } from "../lib/referenceData";

/**
 * Manual vendor discovery (BPD 6.8 / 5.9): find cranes without an enquiry.
 *
 * This is a read, not a recommendation: nothing is snapshotted, no line is
 * touched, and the two-set rule (SML vs vendor) does not apply because the
 * search returns vendor cranes only — SML has no fleet (open item 2).
 *
 * Eligibility mirrors the candidate picker where it matters — an approved,
 * unsuspended vendor and an approved crane — but it is deliberately looser
 * about availability, because discovery is a browse tool: the user chooses
 * whether to include reserved or under-maintenance cranes, and the status is
 * shown on every row. Distance is produced only when the user supplies a site
 * pin or address, which the configured provider (Google, stub or disabled)
 * measures like everywhere else.
 */

export interface DiscoveryActor {
  id: string;
  email: string;
  role: UserRole;
  vendorId: string | null;
}

function assertInternal(actor: DiscoveryActor): void {
  if (actor.role !== "admin_user" && actor.role !== "sales_user") {
    throw AppError.forbidden("Vendor discovery is available to SML staff only");
  }
}

export interface DiscoveryCrane {
  craneId: string;
  vendorId: string;
  vendorName: string;
  vendorCompanySize: string | null;
  vendorFleetSize: number;
  typeOfCraneCode: string;
  typeOfCraneName: string;
  capacityT: number;
  make: string;
  model: string;
  yom: number;
  currentStatus: string;
  currentLocation: string;
  stateCode: string;
  stateName: string;
  availableFrom: string | null;
  expectedReadyDate: string | null;
  ownershipType: string;
  serialRegistrationNo: string;
  mainBoomM: number | null;
  fixedJibM: number | null;
  luffingJibM: number | null;
  windJibM: number | null;
  latitude: number | null;
  longitude: number | null;
  locationUnverified: boolean;
  stale: boolean;
  daysSinceUpdate: number;
  distanceKm: number | null;
  distanceMethod: string | null;
  distanceApproximate: boolean;
}

export interface DiscoveryGroup {
  vendorId: string;
  vendorName: string;
  companySize: string | null;
  fleetSize: number;
  nearestKm: number | null;
  distanceMethod: string | null;
  distanceApproximate: boolean;
  cranes: DiscoveryCrane[];
}

/**
 * One dot per vendor for the density layer, placed from the vendor's address
 * rather than from its cranes.
 *
 * `source: "state"` is the normal case: the vendor's registered state, resolved
 * to that state's centre. `source: "fleet"` is the fallback for a vendor whose
 * address state is missing or not in the state master — the centre of its
 * located cranes — so a vendor never disappears from the map without a trace.
 */
export interface DiscoveryVendorPoint {
  vendorId: string;
  vendorName: string;
  stateCode: string | null;
  stateName: string | null;
  latitude: number;
  longitude: number;
  craneCount: number;
  source: "state" | "fleet";
}

export interface DiscoveryResult {
  distancesAvailable: boolean;
  site: { latitude: number; longitude: number } | null;
  groups: DiscoveryGroup[];
  unverified: DiscoveryCrane[];
  vendorPoints: DiscoveryVendorPoint[];
  totalMatched: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function num(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function daysSince(date: Date): number {
  return Math.max(0, Math.floor((Date.now() - date.getTime()) / DAY_MS));
}

/**
 * One point per vendor in the result set, placed from the vendor's address.
 *
 * Vendors are collected across all matching cranes — including cranes with no
 * coordinates — because a vendor's place on the map no longer depends on its
 * machines being pinned. The address state resolves to that state's centre; the
 * crane centre is only the fallback when the address state is missing or not in
 * the state master, and `source` records which was used so the screen can say so.
 */
function buildVendorPoints(rows: DiscoveryRow[]): DiscoveryVendorPoint[] {
  const vendors = new Map<
    string,
    { row: DiscoveryRow; cranes: number; latSum: number; lngSum: number; located: number }
  >();

  for (const row of rows) {
    const entry =
      vendors.get(row.vendorId) ??
      { row, cranes: 0, latSum: 0, lngSum: 0, located: 0 };
    entry.cranes += 1;
    const lat = num(row.latitude);
    const lng = num(row.longitude);
    if (lat !== null && lng !== null) {
      entry.latSum += lat;
      entry.lngSum += lng;
      entry.located += 1;
    }
    vendors.set(row.vendorId, entry);
  }

  const points: DiscoveryVendorPoint[] = [];
  for (const [vendorId, entry] of vendors) {
    const stateCode = entry.row.vendor.stateCode;
    const centre = stateCode ? STATE_CENTRES[stateCode] : undefined;
    const base = {
      vendorId,
      vendorName: entry.row.vendor.name ?? "The vendor",
      stateCode,
      stateName: entry.row.vendor.addressState?.name ?? null,
      craneCount: entry.cranes,
    };

    if (centre) {
      points.push({ ...base, latitude: centre.lat, longitude: centre.lng, source: "state" });
    } else if (entry.located > 0) {
      points.push({
        ...base,
        latitude: entry.latSum / entry.located,
        longitude: entry.lngSum / entry.located,
        source: "fleet",
      });
    }
  }

  return points.sort((a, b) => a.vendorName.localeCompare(b.vendorName));
}

const DISCOVERY_SELECT = {
  id: true,
  vendorId: true,
  typeOfCraneCode: true,
  capacityT: true,
  make: true,
  model: true,
  yom: true,
  currentStatus: true,
  currentLocation: true,
  stateCode: true,
  availableFrom: true,
  expectedReadyDate: true,
  ownershipType: true,
  serialRegistrationNo: true,
  mainBoomM: true,
  fixedJibM: true,
  luffingJibM: true,
  windJibM: true,
  latitude: true,
  longitude: true,
  statusUpdatedAt: true,
  typeOfCrane: { select: { name: true } },
  state: { select: { name: true } },
  vendor: {
    select: {
      id: true,
      name: true,
      companySize: true,
      totalFleetSize: true,
      // The vendor's own address state, which is what places it on the map —
      // not the state of the crane, which is where the machine currently is.
      stateCode: true,
      addressState: { select: { name: true } },
    },
  },
} as const;

type DiscoveryRow = {
  id: string;
  vendorId: string;
  typeOfCraneCode: string;
  capacityT: unknown;
  make: string;
  model: string;
  yom: number;
  currentStatus: string;
  currentLocation: string;
  stateCode: string;
  availableFrom: Date | null;
  expectedReadyDate: Date | null;
  ownershipType: string;
  serialRegistrationNo: string;
  mainBoomM: unknown;
  fixedJibM: unknown;
  luffingJibM: unknown;
  windJibM: unknown;
  latitude: unknown;
  longitude: unknown;
  statusUpdatedAt: Date;
  typeOfCrane: { name: string };
  state: { name: string };
  vendor: {
    id: string;
    name: string | null;
    companySize: string | null;
    totalFleetSize: number;
    stateCode: string | null;
    addressState: { name: string } | null;
  };
};

/**
 * The crane-level filter shared by the list and the calendar tab.
 *
 * Both views must show the same cranes, so they must be filtered by the same
 * rules. Keeping the rules here — rather than letting the calendar re-apply a
 * second copy — is what stops the two screens from disagreeing about what
 * "matches the filters" means. The hire window is part of it: a crane that
 * cannot serve the window does not belong on either screen.
 */
function discoveryWhere(query: DiscoveryQuery, opts: { skipLocationText?: boolean } = {}): Prisma.CraneWhereInput {
  const availability =
    query.availability && query.availability !== "ALL" ? query.availability : null;
  const capacity = query.capacityT;

  // A hire window is stricter than a status browse: the crane has to be free at
  // the start and stay free to the end. The crane's own release date says when
  // a busy crane comes back, and an ACTIVE reservation that touches the window
  // disqualifies it — the same overlap rule the database enforces between two
  // reservations. Under Maintenance is admitted only when its expected-ready
  // date is known and falls before the window opens; a crane with no date is
  // not a commitment anybody can make.
  const window =
    query.availableFrom && query.availableTo
      ? { from: query.availableFrom, to: query.availableTo }
      : null;

  return {
    ...(query.includeInactive ? {} : { isActive: true }),
    approvalStatus: CraneApprovalStatus.APPROVED,
    ...(query.craneType ? { typeOfCraneCode: query.craneType } : {}),
    ...(capacity !== undefined ? { capacityT: { gte: capacity } } : {}),
    ...(query.region ? { stateCode: query.region } : {}),
    // "Available" on the browse filter also carries the informational movement
    // states; only RESERVED is a working commitment.
    ...(availability
      ? {
          currentStatus:
            availability === CraneStatus.AVAILABLE
              ? { in: [...AVAILABLE_LIKE_STATUSES] }
              : availability === CraneStatus.RESERVED
                ? { in: [...BUSY_STATUSES] }
                : availability,
        }
      : {}),
    ...(window
      ? {
          AND: [
            {
              OR: [
                {
                  currentStatus: { in: [...AVAILABLE_LIKE_STATUSES] },
                },
                {
                  currentStatus: { in: [...BUSY_STATUSES] },
                  availableFrom: { lte: window.from },
                },
                {
                  currentStatus: CraneStatus.UNDER_MAINTENANCE,
                  expectedReadyDate: { lte: window.from },
                },
              ],
            },
            {
              reservations: {
                none: {
                  status: ReservationStatus.ACTIVE,
                  startDate: { lte: window.to },
                  endDate: { gte: window.from },
                },
              },
            },
          ],
        }
      : {}),
    ...(query.yomFrom !== undefined || query.yomTo !== undefined
      ? {
          yom: {
            ...(query.yomFrom !== undefined ? { gte: query.yomFrom } : {}),
            ...(query.yomTo !== undefined ? { lte: query.yomTo } : {}),
          },
        }
      : {}),
    ...(query.location && !opts.skipLocationText
      ? {
          OR: [
            { currentLocation: { contains: query.location, mode: "insensitive" } },
            { state: { name: { contains: query.location, mode: "insensitive" } } },
            { make: { contains: query.location, mode: "insensitive" } },
            { model: { contains: query.location, mode: "insensitive" } },
          ],
        }
      : {}),
    vendor: {
      onboardingStatus: "APPROVED",
      suspendedAt: null,
      ...(query.vendorName
        ? { name: { contains: query.vendorName, mode: "insensitive" } }
        : {}),
      ...(query.vendorRegion
        ? { operatingRegions: { some: { stateCode: query.vendorRegion } } }
        : {}),
      ...(query.companySize ? { companySize: query.companySize } : {}),
      ...(query.fleetSizeMin !== undefined
        ? { totalFleetSize: { gte: query.fleetSizeMin } }
        : {}),
    },
  };
}

/**
 * "Pune" means cranes in and around Pune, not only rows with the word in them.
 * Straight-line radius around the geocoded place; a crane's own pin decides.
 */
const NEARBY_RADIUS_KM = 150;

async function geocodeCraneLocation(location: string): Promise<GeoPoint | null> {
  // The stub invents coordinates; a made-up centre would pull in the wrong cranes.
  if (getGeoProvider().name === "stub") return null;
  const found = await tryGeocode({ location, state: "", pincode: null });
  return found.ok ? found.point : null;
}

export async function searchCranes(
  rawQuery: unknown,
  actor: DiscoveryActor,
): Promise<DiscoveryResult> {
  assertInternal(actor);
  const parsed = discoveryQuerySchema.safeParse(rawQuery ?? {});
  if (!parsed.success) throw parsed.error;
  const query: DiscoveryQuery = parsed.data;

  const settings = await getSettings();

  // "Crane location": cranes in or near the place typed. When the place can be
  // geocoded, the text match is widened to a radius around it; otherwise the
  // plain text match stands, as before.
  const originPoint = query.location ? await geocodeCraneLocation(query.location) : null;

  let rows = (await prisma.crane.findMany({
    where: discoveryWhere(query, { skipLocationText: originPoint !== null }),
    select: DISCOVERY_SELECT,
  })) as unknown as DiscoveryRow[];

  const fromOrigin = new Map<string, number>();
  if (originPoint && query.location) {
    const needle = query.location.toLowerCase();
    const parts = needle.split(",").map((part) => part.trim()).filter(Boolean);
    rows = rows.filter((row) => {
      const lat = num(row.latitude);
      const lng = num(row.longitude);
      if (lat !== null && lng !== null) {
        const km = straightLineKm(originPoint, { lat, lng });
        fromOrigin.set(row.id, km);
        if (km <= NEARBY_RADIUS_KM) return true;
      }
      // A crane with no pin (or one outside the radius) still counts when its
      // own location text says it is there.
      const place = `${row.currentLocation} ${row.state.name}`.toLowerCase();
      return parts.every((part) => place.includes(part));
    });
  }

  // A site arrives either as a coordinate pair (what the map sends back) or as
  // free text (what a user with no pin can type). The pair wins; the text goes
  // through the configured geo provider, which is Google when one is set.
  let sitePoint: GeoPoint | null = null;
  const siteLat = query.siteLat;
  const siteLng = query.siteLng;
  if (
    siteLat !== undefined &&
    siteLng !== undefined &&
    Number.isFinite(siteLat) &&
    Number.isFinite(siteLng)
  ) {
    sitePoint = { lat: siteLat, lng: siteLng };
  } else if (query.siteLocation) {
    const geocoded = await tryGeocode({
      location: query.siteLocation,
      state: "",
      pincode: query.sitePincode ?? null,
    });
    if (geocoded.ok) sitePoint = geocoded.point;
  }
  const hasSite = sitePoint !== null;

  const located: DiscoveryRow[] = [];
  const unverifiedRows: DiscoveryRow[] = [];
  for (const row of rows) {
    if (num(row.latitude) === null || num(row.longitude) === null) unverifiedRows.push(row);
    else located.push(row);
  }

  const measured = new Map<string, Distance | null>();
  if (sitePoint) {
    const results = await distancesFrom(
      sitePoint,
      located.map((r) => ({
        lat: num(r.latitude) as number,
        lng: num(r.longitude) as number,
      })),
    );
    located.forEach((row, i) => measured.set(row.id, results[i] ?? null));
  }

  const shape = (row: DiscoveryRow, distance: Distance | null): DiscoveryCrane => {
    const days = daysSince(row.statusUpdatedAt);
    return {
      craneId: row.id,
      vendorId: row.vendorId,
      vendorName: row.vendor.name ?? "The vendor",
      vendorCompanySize: row.vendor.companySize,
      vendorFleetSize: row.vendor.totalFleetSize,
      typeOfCraneCode: row.typeOfCraneCode,
      typeOfCraneName: row.typeOfCrane.name,
      capacityT: num(row.capacityT) ?? 0,
      make: row.make,
      model: row.model,
      yom: row.yom,
      currentStatus: row.currentStatus,
      currentLocation: row.currentLocation,
      stateCode: row.stateCode,
      stateName: row.state.name,
      availableFrom: row.availableFrom ? row.availableFrom.toISOString() : null,
      expectedReadyDate: row.expectedReadyDate
        ? row.expectedReadyDate.toISOString()
        : null,
      ownershipType: row.ownershipType,
      serialRegistrationNo: row.serialRegistrationNo,
      mainBoomM: num(row.mainBoomM),
      fixedJibM: num(row.fixedJibM),
      luffingJibM: num(row.luffingJibM),
      windJibM: num(row.windJibM),
      latitude: num(row.latitude),
      longitude: num(row.longitude),
      locationUnverified: false,
      stale: days >= settings.staleFlagDays,
      daysSinceUpdate: days,
      distanceKm: distance?.km ?? null,
      distanceMethod: distance?.method ?? null,
      distanceApproximate: distance?.approximate ?? false,
    };
  };

  const locatedCranes = located.map((row) => shape(row, measured.get(row.id) ?? null));
  locatedCranes.sort((a, b) => {
    if (a.distanceKm === null && b.distanceKm === null) {
      const near = (id: string) => fromOrigin.get(id) ?? Number.POSITIVE_INFINITY;
      const byOrigin = near(a.craneId) - near(b.craneId);
      if (Number.isFinite(byOrigin) && byOrigin !== 0) return byOrigin;
      return a.capacityT - b.capacityT;
    }
    if (a.distanceKm === null) return 1;
    if (b.distanceKm === null) return -1;
    return a.distanceKm - b.distanceKm;
  });

  const groups = new Map<string, DiscoveryGroup>();
  for (const crane of locatedCranes) {
    let group = groups.get(crane.vendorId);
    if (!group) {
      group = {
        vendorId: crane.vendorId,
        vendorName: crane.vendorName,
        companySize: crane.vendorCompanySize,
        fleetSize: crane.vendorFleetSize,
        nearestKm: null,
        distanceMethod: null,
        distanceApproximate: false,
        cranes: [],
      };
      groups.set(crane.vendorId, group);
    }
    group.cranes.push(crane);
  }
  for (const group of groups.values()) {
    const first = group.cranes[0];
    group.nearestKm = first?.distanceKm ?? null;
    group.distanceMethod = first?.distanceMethod ?? null;
    group.distanceApproximate = first?.distanceApproximate ?? false;
  }

  const unverified = unverifiedRows.map((row) => ({
    ...shape(row, null),
    locationUnverified: true,
  }));

  return {
    distancesAvailable: hasSite,
    site: sitePoint ? { latitude: sitePoint.lat, longitude: sitePoint.lng } : null,
    groups: [...groups.values()].sort((a, b) => {
      if (a.nearestKm === null && b.nearestKm === null)
        return a.vendorName.localeCompare(b.vendorName);
      if (a.nearestKm === null) return 1;
      if (b.nearestKm === null) return -1;
      return a.nearestKm - b.nearestKm;
    }),
    unverified,
    vendorPoints: buildVendorPoints(rows),
    totalMatched: locatedCranes.length + unverified.length,
  };
}

export interface DiscoveryCalendarResult {
  calendar: CalendarView;
  totalMatched: number;
}

/**
 * The discovery results as a calendar (P4, BPD 6.8).
 *
 * The list answers "which cranes match"; the calendar answers "when are they
 * busy". Both apply the same filter (`discoveryWhere`), so switching tabs
 * cannot change which cranes are in scope — only how they are drawn. Day states
 * come from the booking calendar's own read: a reservation wins over the
 * crane's stored status, which holds until its `availableFrom` (Reserved) or
 * `expectedReadyDate` (Under maintenance). The hire window narrows the set.
 */
export async function discoveryCalendar(
  raw: unknown,
  actor: DiscoveryActor,
): Promise<DiscoveryCalendarResult> {
  assertInternal(actor);
  const parsed = discoveryQuerySchema.safeParse(raw ?? {});
  if (!parsed.success) throw parsed.error;
  const query: DiscoveryQuery = parsed.data;

  // The same bounded range the booking calendar accepts, so a month grid here
  // and a month grid there can never be asked for different-sized windows.
  const range: CalendarQuery = calendarQuerySchema.parse(raw ?? {});

  const rows = await prisma.crane.findMany({
    where: discoveryWhere(query),
    select: { id: true },
  });

  const calendar = await calendarForCranes(
    rows.map((row) => row.id),
    range.from,
    range.to,
  );

  return { calendar, totalMatched: calendar.cranes.length };
}

/** Filter options for the discovery form, read from the live data. */
export async function discoveryFacets() {
  const [craneTypes, states, sizes] = await Promise.all([
    prisma.craneType.findMany({
      orderBy: { sortOrder: "asc" },
      select: { code: true, name: true },
    }),
    prisma.state.findMany({ orderBy: { name: "asc" }, select: { code: true, name: true } }),
    prisma.vendor.findMany({
      where: { companySize: { not: null }, onboardingStatus: "APPROVED", suspendedAt: null },
      distinct: ["companySize"],
      select: { companySize: true },
      orderBy: { companySize: "asc" },
    }),
  ]);

  return {
    craneTypes,
    states,
    companySizes: sizes
      .map((row) => row.companySize)
      .filter((size): size is string => Boolean(size)),
    availability: [...BROWSE_AVAILABILITY_VALUES],
  };
}

