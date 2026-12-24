import { prisma } from "../lib/database";
import { nextCraneCode } from "../lib/craneCode";
import { AppError } from "../middleware/errorHandler";
import type { AuthedRequest } from "../middleware/auth";
import { can } from "../utils/rbac";
import { storage } from "../lib/storage";
import { recordAudit, diff } from "./audit.service";
import { dispatchCraneEvent } from "./salesforce.service";
import { getSettings, type PortalSettings } from "../utils/settings";
import { isInsideIndia, tryGeocode, type GeoPoint } from "../lib/geo";
import { findListedCity } from "../lib/cityList";
import { startOfUtcDay, todayUtcMidnight } from "../lib/dates";
import { invalidateDistancesFrom } from "./distance.service";
import { formatDate } from "../lib/emailFormat";
import { activeReservationsByCrane, effectiveCraneStatus } from "./reservations.service";
import {
  createCraneSchema,
  updateCraneSchema,
  quickUpdateSchema,
  listCranesQuerySchema,
  type CreateCraneInput,
  type UpdateCraneInput,
  type QuickUpdateInput,
  type ListCranesQuery,
} from "../validation/craneFields";
import {
  CRANE_STATUS_CHOICE_SENTENCE,
  CRANE_STATUS_LABELS,
  VENDOR_SELECTABLE_STATUSES,
  isReservedStatus,
  keepsAvailableFrom,
  needsAvailableFrom,
} from "../lib/craneStatus";
import {
  CraneStatus,
  ReservationStatus,
  ReservationType,
  RfqStatus,
  ThreadStatus,
  Prisma,
} from "../generated/prisma/client";
import type { ValidatedUpload } from "../middleware/upload";

/**
 * Fleet management (brief 7.4, with the rules of section 6).
 *
 * Three rules shape the whole file.
 *
 * **Ownership is a row question, never a parameter.** A vendor user reads and
 * writes through `vendorId` taken from their verified token; the `craneId` in
 * the path only ever selects *which* of their own rows. Every read goes through
 * `loadScoped`, so there is no query in this file that can return another
 * vendor's crane.
 *
 * **Deployed is a flag, not a status.** It can only be set on a RESERVED crane
 * and it moves the crane to the booked RFQ's site. Booked and
 * Hired are reservation-derived badges, never stored crane statuses.
 *
 * **Geocoding never blocks a save.** Brief 6.3 requires the crane to be stored
 * even when the lookup fails, flagged "location unverified" so future distance
 * sorting never treats it as real. A provider outage must not cost a vendor
 * their data entry.
 */

export interface Actor {
  id: string;
  email: string;
  role: AuthedRequest["user"]["role"];
  vendorId: string | null;
}

function actorOf(user: AuthedRequest["user"]): Actor {
  return {
    id: user.id,
    email: user.email,
    role: user.role,
    vendorId: user.vendorId,
  };
}

/** Audit wants the whole token user; the service carries only what it uses. */
function auditActor(actor: Actor): AuthedRequest["user"] {
  return {
    id: actor.id,
    email: actor.email,
    role: actor.role,
    vendorId: actor.vendorId,
  } as AuthedRequest["user"];
}

/**
 * A vendor must have a vendor record before a crane can belong to them. Approved
 * vendors reach the portal through activation, so this is mostly a guard
 * against a half-provisioned account.
 */
function requireVendorId(actor: Actor): string {
  if (!actor.vendorId) {
    throw AppError.forbidden(
      "Your account is not linked to a vendor record yet",
    );
  }
  return actor.vendorId;
}

/**
 * Brief D1: sales and admin maintain any approved vendor's fleet using the same
 * forms, and every such change is marked "on behalf of". A vendor is pinned to
 * their own record; an internal caller must name the vendor and hold
 * `fleet:edit_all`.
 */
async function resolveWriteTarget(
  actor: Actor,
  requestedVendorId?: string,
): Promise<{ vendorId: string; onBehalf: boolean }> {
  if (actor.role === "vendor_user") {
    return { vendorId: requireVendorId(actor), onBehalf: false };
  }
  if (!can(actor.role, "fleet:edit_all")) {
    throw AppError.forbidden("You do not have permission to edit vendor fleets");
  }
  if (!requestedVendorId) {
    throw AppError.badRequest("Choose the vendor whose fleet you are updating");
  }
  const vendor = await prisma.vendor.findFirst({
    where: { id: requestedVendorId, onboardingStatus: "APPROVED" },
    select: { id: true },
  });
  if (!vendor) throw AppError.notFound("That vendor was not found");
  return { vendorId: vendor.id, onBehalf: true };
}

/**
 * The vendor a bulk import writes to.
 *
 * Resolved once, before any row is read, so a sheet aimed at a vendor who is
 * missing, not approved, or outside the caller's permission is refused without
 * parsing 250 rows and without writing anything.
 */
export async function resolveImportTarget(actor: Actor, vendorId: string) {
  return resolveWriteTarget(actor, vendorId);
}

/** The write half of {@link resolveWriteTarget} for an existing crane. */
function onBehalfOf(actor: Actor, existing: { vendorId: string }): boolean {
  if (actor.role === "vendor_user") {
    if (existing.vendorId !== requireVendorId(actor)) {
      throw AppError.notFound("Crane not found");
    }
    return false;
  }
  if (!can(actor.role, "fleet:edit_all")) {
    throw AppError.forbidden("You do not have permission to edit vendor fleets");
  }
  return true;
}

const CRANE_SELECT = {
  id: true,
  vendorId: true,
  typeOfCraneCode: true,
  capacityT: true,
  currentStatus: true,
  isDeployed: true,
  currentLocation: true,
  stateCode: true,
  make: true,
  model: true,
  yom: true,
  modelReviewNote: true,
  mainBoomM: true,
  fixedJibM: true,
  luffingJibM: true,
  windJibM: true,
  serialRegistrationNo: true,
  craneCode: true,
  pincode: true,
  latitude: true,
  longitude: true,
  coordinateSource: true,
  geocodedBy: true,
  geocodedAt: true,
  availableFrom: true,
  loadChartFileRef: true,
  loadChartFileName: true,
  loadChartMimeType: true,
  loadChartSizeBytes: true,
  isActive: true,
  statusUpdatedAt: true,
  createdAt: true,
  updatedAt: true,
  updatedBy: true,
  typeOfCrane: { select: { code: true, name: true } },
  state: { select: { code: true, name: true } },
} as const;

/**
 * The moves brief 5.2 requires an audit entry for, and the same set that
 * restarts the stale-data clock.
 */
const AUDITED_MOVE_FIELDS: string[] = [
  "currentStatus",
  "isDeployed",
  "currentLocation",
  "stateCode",
  "availableFrom",
];

/**
 * The map pin and where it came from, audited alongside every location move so
 * the history shows each geocode (Google, the city list, or a hand-placed pin).
 */
const AUDITED_PIN_FIELDS: string[] = ["latitude", "longitude", "coordinateSource", "geocodedBy"];

function pinOf(row: {
  latitude: unknown;
  longitude: unknown;
  coordinateSource: unknown;
  geocodedBy: unknown;
}): Record<string, unknown> {
  return {
    latitude: row.latitude === null ? null : Number(row.latitude),
    longitude: row.longitude === null ? null : Number(row.longitude),
    coordinateSource: row.coordinateSource ?? null,
    geocodedBy: row.geocodedBy ?? null,
  };
}

export interface CraneFreshness {
  /** Whole days since the status or location data was last confirmed. */
  daysSinceUpdate: number;
  /** Past the "please update" window; reminders start here (brief 6.5). */
  dueForUpdate: boolean;
  /** Past the stale window; this is the flag the fleet list sorts by. */
  stale: boolean;
  /** ISO date the stale flag was crossed, for display. */
  staleSince: string | null;
}

export interface CraneView {
  id: string;
  vendorId: string;
  typeOfCraneCode: string;
  typeOfCrane: { code: string; name: string } | null;
  capacityT: number;
  currentStatus: CraneStatus;
  /** The stored status — the vendor's own word — for the forms that edit it. */
  storedStatus: CraneStatus;
  /** Only true while the crane is RESERVED and booked for an enquiry. */
  isDeployed: boolean;
  currentLocation: string;
  stateCode: string;
  state: { code: string; name: string } | null;
  make: string;
  model: string;
  yom: number;
  /** Review flag when other cranes record this make+model differently. */
  modelReviewNote: string | null;
  mainBoomM: number | null;
  fixedJibM: number | null;
  luffingJibM: number | null;
  windJibM: number | null;
  serialRegistrationNo: string;
  craneCode: string;
  pincode: string | null;
  latitude: number | null;
  longitude: number | null;
  coordinateSource: "auto" | "manual" | null;
  geocodedBy: string | null;
  geocodedAt: string | null;
  /** True when the crane has no coordinates, so it cannot be distance-sorted. */
  locationUnverified: boolean;
  /**
   * Freshness of the status and location data (brief 6.5). `statusUpdatedAt` is
   * the clock: it is bumped by a status or location change and by
   * "confirm still accurate", but not by a spec-sheet edit.
   */
  freshness: CraneFreshness;
  availableFrom: string | null;
  /** Brief D1: the last change was made by an SML user for the vendor. */
  loadChart: {
    fileName: string;
    mimeType: string;
    sizeBytes: number | null;
  } | null;
  isActive: boolean;
  statusUpdatedAt: string;
  createdAt: string;
  updatedAt: string;
  updatedBy: string | null;
  /** Set for internal readers, so a queue can show whose crane it is. */
  vendorName?: string | null;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Starts of days, so day counts do not drift with the time of day. */
function startOfDay(d: Date): number {
  // UTC, matching `staleSince` below, which formats the result with
  // `toISOString().slice(0, 10)` — a local midnight west of UTC would format as
  // the previous day.
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

function freshnessOf(
  row: { statusUpdatedAt: Date; isActive: boolean },
  settings: PortalSettings,
): CraneFreshness {
  const daysSinceUpdate = Math.max(
    0,
    Math.round(
      (startOfDay(new Date()) - startOfDay(row.statusUpdatedAt)) / DAY_MS,
    ),
  );

  // An inactive crane is out of the fleet, so there is nothing to remind about.
  if (!row.isActive) {
    return {
      daysSinceUpdate,
      dueForUpdate: false,
      stale: false,
      staleSince: null,
    };
  }

  const stale = daysSinceUpdate >= settings.staleFlagDays;
  return {
    daysSinceUpdate,
    dueForUpdate: daysSinceUpdate >= settings.staleDueDays,
    stale,
    staleSince: stale
      ? new Date(
          startOfDay(row.statusUpdatedAt) + settings.staleFlagDays * DAY_MS,
        )
          .toISOString()
          .slice(0, 10)
      : null,
  };
}

async function toView(
  row: any,
  reservations: Array<{ type: ReservationType; startDate: Date; endDate: Date }> = [],
): Promise<CraneView> {
  const settings = await getSettings();
  return {
    id: row.id,
    vendorId: row.vendorId,
    typeOfCraneCode: row.typeOfCraneCode,
    typeOfCrane: row.typeOfCrane ?? null,
    capacityT: Number(row.capacityT),
    // The status the screens read: derived from the crane's reservations (a
    // booking covering today reads Reserved; a Reserved left over from an
    // award whose booking starts later reads Available). `storedStatus` keeps
    // the vendor's own word for the forms that edit the status.
    currentStatus: effectiveCraneStatus(row, reservations, new Date()),
    storedStatus: row.currentStatus,
    isDeployed: Boolean(row.isDeployed),
    currentLocation: row.currentLocation,
    stateCode: row.stateCode,
    state: row.state ?? null,
    make: row.make,
    model: row.model,
    yom: row.yom,
    modelReviewNote: row.modelReviewNote ?? null,
    mainBoomM: row.mainBoomM === null ? null : Number(row.mainBoomM),
    fixedJibM: row.fixedJibM === null ? null : Number(row.fixedJibM),
    luffingJibM: row.luffingJibM === null ? null : Number(row.luffingJibM),
    windJibM: row.windJibM === null ? null : Number(row.windJibM),
    serialRegistrationNo: row.serialRegistrationNo,
    craneCode: row.craneCode,
    pincode: row.pincode,
    latitude: row.latitude === null ? null : Number(row.latitude),
    longitude: row.longitude === null ? null : Number(row.longitude),
    coordinateSource: row.coordinateSource,
    geocodedBy: row.geocodedBy,
    geocodedAt: row.geocodedAt ? row.geocodedAt.toISOString() : null,
    locationUnverified: row.latitude === null || row.longitude === null,
    freshness: freshnessOf(row, settings),
    availableFrom: row.availableFrom ? row.availableFrom.toISOString() : null,
    loadChart: row.loadChartFileName
      ? {
          fileName: row.loadChartFileName,
          mimeType: row.loadChartMimeType ?? "application/octet-stream",
          sizeBytes: row.loadChartSizeBytes ?? null,
        }
      : null,
    isActive: row.isActive,
    statusUpdatedAt: row.statusUpdatedAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    updatedBy: row.updatedBy,
    ...(row.vendor ? { vendorName: row.vendor.name } : {}),
  };
}

/**
 * Loads one crane, scoped to what the actor is allowed to see.
 *
 * A vendor asking for someone else's crane gets the same 404 as a crane that
 * does not exist, rather than a 403 — a 403 would confirm the row is real and
 * turn the id into an enumeration oracle.
 */
async function loadScoped(actor: Actor, craneId: string) {
  const vendorId = actor.role === "vendor_user" ? requireVendorId(actor) : null;

  const row = await prisma.crane.findFirst({
    where: {
      id: craneId,
      ...(vendorId ? { vendorId } : {}),
      ...(actor.role === "vendor_user"
        ? {}
        : { vendor: { onboardingStatus: "APPROVED" } }),
    },
    select: { ...CRANE_SELECT, vendor: { select: { name: true } } },
  });

  if (!row) throw AppError.notFound("Crane not found");
  return row;
}

// ---------------------------------------------------------------------------
// Reference lookups and shared rules
// ---------------------------------------------------------------------------

/**
 * The city must be a town on the city list for the chosen state, and is saved
 * with the list's spelling. An edit that keeps the crane's current city and
 * state is let through, so an older crane saved with free text, or a deployed
 * crane standing at an RFQ site, can still be edited without being moved.
 */
function assertListedCity(
  input: { currentLocation: string; stateCode: string },
  existing: { currentLocation: string; stateCode: string } | null,
): void {
  if (
    existing &&
    input.currentLocation === existing.currentLocation &&
    input.stateCode === existing.stateCode
  ) {
    return;
  }
  const city = findListedCity(input.stateCode, input.currentLocation);
  if (!city) {
    const message = "Choose a city from the list for the selected state";
    throw new AppError(message, 400, "VALIDATION_ERROR", [
      { path: "currentLocation", message },
    ]);
  }
  input.currentLocation = city.name;
}

/** Rejects a crane type or state that is not in the reference tables. */
async function assertReferences(input: {
  typeOfCraneCode: string;
  stateCode: string;
}) {
  const [type, state] = await Promise.all([
    prisma.craneType.findUnique({
      where: { code: input.typeOfCraneCode },
      select: { code: true },
    }),
    prisma.state.findUnique({
      where: { code: input.stateCode },
      select: { code: true },
    }),
  ]);
  if (!type) throw AppError.badRequest("Choose a crane type from the list");
  if (!state) throw AppError.badRequest("Choose a state from the list");
}

/**
 * Duplicate detection (brief 6.2).
 *
 * Only *active* cranes count, because the unique index is partial: a vendor who
 * deactivates a crane must be able to enter the same serial again later. The
 * existing crane's id comes back in the error details so the UI can offer a link
 * to it instead of only saying "no".
 */
async function assertNoDuplicate(
  vendorId: string,
  serialRegistrationNo: string,
  excludeCraneId?: string,
) {
  const existing = await prisma.crane.findFirst({
    where: {
      vendorId,
      // Case-insensitive: the DB's unique index is case-sensitive, so without
      // this the pre-check would pass and the insert would still collide.
      serialRegistrationNo: {
        equals: serialRegistrationNo,
        mode: "insensitive",
      },
      isActive: true,
      ...(excludeCraneId ? { id: { not: excludeCraneId } } : {}),
    },
    select: { id: true, currentStatus: true },
  });

  if (existing) {
    throw AppError.conflict(
      `You already have an active crane with serial / registration number ${serialRegistrationNo}`,
      { existingCraneId: existing.id, existingStatus: existing.currentStatus },
    );
  }
}

/** A vendor may only ever write one of the seven crane statuses. */
function assertVendorStatus(status: CraneStatus) {
  if (!VENDOR_SELECTABLE_STATUSES.includes(status as never)) {
    throw AppError.badRequest(`Choose ${CRANE_STATUS_CHOICE_SENTENCE}`);
  }
}

/**
 * Works out `availableFrom` from a requested status and date.
 *
 * Booked, On hire and Under maintenance need a date of today or later; Not
 * Available may have one. Every other status clears it: Available,
 * Mobilization and Demobilization assert no date.
 */
function resolveAvailableFrom(
  status: CraneStatus,
  requested: Date | null | undefined,
  existing: Date | null,
): Date | null {
  if (!keepsAvailableFrom(status)) return null;
  const value = requested === undefined ? existing : requested;
  if (!value) {
    if (needsAvailableFrom(status)) {
      throw AppError.badRequest(`A crane that is ${CRANE_STATUS_LABELS[status]} needs the date it becomes available`);
    }
    return null;
  }
  // UTC-anchored: the vendor picked a calendar day, and truncating that in the
  // server's local zone stored a different day west of UTC. See lib/dates.ts.
  const day = startOfUtcDay(value);
  if (day < todayUtcMidnight()) {
    throw AppError.badRequest("The available-from date must be today or later");
  }
  return day;
}

/**
 * Turns a manual pin into stored coordinates.
 *
 * Brief 6.3: a pin the vendor confirmed or dragged is `manual`, and an automatic
 * geocode must not overwrite it. Bounds are checked here for a clear message;
 * the database CHECK is the backstop.
 */
function manualPoint(input: {
  latitude?: number | null;
  longitude?: number | null;
}): GeoPoint | null {
  const hasLat = input.latitude !== undefined && input.latitude !== null;
  const hasLng = input.longitude !== undefined && input.longitude !== null;
  if (!hasLat && !hasLng) return null;
  if (!hasLat || !hasLng) {
    throw AppError.badRequest(
      "Give both a latitude and a longitude, or neither",
    );
  }
  const point = { lat: Number(input.latitude), lng: Number(input.longitude) };
  if (!isInsideIndia(point)) {
    throw AppError.badRequest(
      "That pin is outside India. Drag the pin to the crane's location.",
    );
  }
  return point;
}

type CoordinateFields = {
  latitude: number | null;
  longitude: number | null;
  coordinateSource: "auto" | "manual" | null;
  geocodedBy: string | null;
  geocodedAt: Date | null;
};

/**
 * Decides what to do about coordinates after a create or an edit.
 *
 * The precedence, from brief 6.3:
 *  - a pin the vendor just dropped or confirmed wins outright;
 *  - otherwise, if the location text (location, state or pincode) changed, geocode
 *    again — including over a previous manual pin, because the vendor moved the
 *    crane and the old pin is now wrong;
 *  - otherwise leave whatever was there, so a manual pin survives an edit that
 *    only changed, say, the boom length.
 */
async function resolveCoordinates(
  existing: {
    latitude: unknown;
    longitude: unknown;
    coordinateSource: unknown;
  } | null,
  next: {
    currentLocation: string;
    stateCode: string;
    pincode: string | null;
    latitude?: number | null;
    longitude?: number | null;
  },
): Promise<CoordinateFields> {
  const manual = manualPoint(next);
  if (manual) {
    return {
      latitude: manual.lat,
      longitude: manual.lng,
      coordinateSource: "manual",
      geocodedBy: null,
      geocodedAt: null,
    };
  }

  const changed =
    !existing ||
    existing.coordinateSource === null ||
    next.currentLocation !== (existing as any).currentLocation ||
    next.stateCode !== (existing as any).stateCode ||
    (next.pincode ?? null) !== ((existing as any).pincode ?? null);

  if (!changed && existing) {
    return {
      latitude: existing.latitude === null ? null : Number(existing.latitude),
      longitude:
        existing.longitude === null ? null : Number(existing.longitude),
      coordinateSource: (existing.coordinateSource ?? null) as
        "auto" | "manual" | null,
      geocodedBy: (existing as any).geocodedBy ?? null,
      geocodedAt: (existing as any).geocodedAt ?? null,
    };
  }

  const result = await tryGeocode({
    location: next.currentLocation,
    state: next.stateCode,
    pincode: next.pincode,
  });

  if (result.ok) {
    return {
      latitude: result.point.lat,
      longitude: result.point.lng,
      coordinateSource: "auto",
      geocodedBy: result.provider,
      geocodedAt: new Date(),
    };
  }

  // Save anyway (brief 6.3). locationUnverified is derived from the null
  // coordinates, so no extra flag is stored.
  return {
    latitude: null,
    longitude: null,
    coordinateSource: null,
    geocodedBy: null,
    geocodedAt: null,
  };
}

/**
 * Drop cached road distances that were measured from a point a crane has just
 * moved away from.
 *
 * The candidate picker (brief 6.9) caches road distances between a job site and
 * each crane. When a crane is re-geocoded its cached distance is stale, and a
 * stale distance is worse than none: sales sorts by it and picks the nearest
 * crane. Both the old and the new point are invalidated — the old one because
 * rows cached *from* it are now wrong, and the new one because a distance cached
 * earlier from the same rounded point may predate this crane's move.
 *
 * Called from create and update only; those are the two places coordinates are
 * written, since the quick-update action delegates to update.
 */
async function invalidateCachedDistances(
  points: Array<GeoPoint | null>,
): Promise<void> {
  for (const point of points) {
    if (!point) continue;
    await invalidateDistancesFrom(point);
  }
}

/**
 * Invalidate cached distances when a crane's point actually moved.
 *
 * Skipped when the coordinates came back unchanged, which is the common case:
 * editing a spec sheet does not move the crane, and deleting cache rows on every
 * keystroke-save would mean the picker re-routes the whole fleet for nothing.
 */
async function invalidateCachedDistancesIfMoved(
  existing: { latitude: unknown; longitude: unknown },
  next: CoordinateFields,
): Promise<void> {
  const before =
    existing.latitude === null || existing.latitude === undefined
      ? null
      : Number(existing.latitude);
  const beforeLng =
    existing.longitude === null || existing.longitude === undefined
      ? null
      : Number(existing.longitude);

  const points: Array<GeoPoint | null> = [
    before !== null && beforeLng !== null
      ? { lat: before, lng: beforeLng }
      : null,
  ];

  if (next.latitude !== null && next.longitude !== null) {
    points.push({ lat: next.latitude, lng: next.longitude });
  }

  await invalidateCachedDistances(points);
}

// ---------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------

/**
 * A review flag, not a block. The portal has no model catalogue, so the
 * existing fleet is the reference: when other cranes record the same make+model
 * with a different crane type or a materially different capacity, the new row
 * probably contradicts it. A model nobody has recorded yet gets no flag — the
 * vendor may simply be right and the older rows wrong, which is why this is a
 * note on the crane's screens rather than a refusal.
 */
async function modelReviewNoteOf(input: {
  make: string;
  model: string;
  typeOfCraneCode: string;
  capacityT: number;
  excludeCraneId?: string;
}): Promise<string | null> {
  const others = await prisma.crane.findMany({
    where: {
      make: { equals: input.make.trim(), mode: "insensitive" },
      model: { equals: input.model.trim(), mode: "insensitive" },
      ...(input.excludeCraneId ? { id: { not: input.excludeCraneId } } : {}),
    },
    select: {
      typeOfCraneCode: true,
      capacityT: true,
      typeOfCrane: { select: { name: true } },
    },
    take: 25,
  });
  if (others.length === 0) return null;

  const typeMismatch = others.some((o) => o.typeOfCraneCode !== input.typeOfCraneCode);
  const capacities = [
    ...new Set(
      others
        .map((o) => Number(o.capacityT))
        .filter((n) => Number.isFinite(n) && n > 0),
    ),
  ];
  const capacityMismatch = capacities.some(
    (cap) => Math.abs(cap - input.capacityT) / Math.max(cap, input.capacityT) > 0.1,
  );
  if (!typeMismatch && !capacityMismatch) return null;

  const parts: string[] = [];
  if (typeMismatch) {
    const names = [...new Set(others.map((o) => o.typeOfCrane?.name ?? o.typeOfCraneCode))];
    parts.push(`the same make and model is recorded as ${names.join(" / ")} elsewhere`);
  }
  if (capacityMismatch) {
    parts.push(`the same make and model is recorded at ${capacities.slice(0, 3).join(", ")} T elsewhere`);
  }
  return `Please review: ${parts.join("; ")}.`;
}

export async function createCrane(
  rawInput: unknown,
  actor: Actor,
  options?: { skipSalesforce?: boolean },
) {
  const parsed = createCraneSchema.safeParse(rawInput);
  if (!parsed.success) throw parsed.error;
  const input = parsed.data as CreateCraneInput;

  const { vendorId, onBehalf } = await resolveWriteTarget(actor, input.vendorId);
  assertVendorStatus(input.currentStatus);
  // A crane is deployed *to* an RFQ's site, and a crane that has just been added
  // has none, so there is no site to move it to.
  if (input.isDeployed) {
    throw AppError.badRequest(
      "A new crane cannot be deployed. Add it, then mark it deployed once it is booked on an RFQ.",
    );
  }
  await assertReferences(input);
  assertListedCity(input, null);
  await assertNoDuplicate(vendorId, input.serialRegistrationNo);

  const coordinates = await resolveCoordinates(null, input);
  const availableFrom = resolveAvailableFrom(
    input.currentStatus,
    input.availableFrom,
    null,
  );
  const now = new Date();

  if (coordinates.latitude !== null && coordinates.longitude !== null) {
    await invalidateCachedDistances([
      { lat: coordinates.latitude, lng: coordinates.longitude },
    ]);
  }

  const craneCode = await nextCraneCode(vendorId);
  const row = await prisma.crane.create({
    data: {
      craneCode,
      vendorId,
      typeOfCraneCode: input.typeOfCraneCode,
      capacityT: input.capacityT,
      currentStatus: input.currentStatus,
      isDeployed: false,
      currentLocation: input.currentLocation,
      stateCode: input.stateCode,
      make: input.make,
      model: input.model,
      yom: input.yom,
      modelReviewNote: await modelReviewNoteOf({
        make: input.make,
        model: input.model,
        typeOfCraneCode: input.typeOfCraneCode,
        capacityT: input.capacityT,
      }),
      mainBoomM: input.mainBoomM,
      fixedJibM: input.fixedJibM,
      luffingJibM: input.luffingJibM,
      windJibM: input.windJibM,
      serialRegistrationNo: input.serialRegistrationNo,
      pincode: input.pincode,
      ...coordinates,
      availableFrom,
      isActive: true,
      // A new crane's clock starts now.
      statusUpdatedAt: now,
      updatedBy: actor.id,
    },
    select: { ...CRANE_SELECT, vendor: { select: { name: true, vendorCode: true } } },
  });

  await recordAudit({
    entity: "crane",
    entityId: row.id,
    action: "crane_created",
    newValue: {
      serialRegistrationNo: row.serialRegistrationNo,
      craneCode: row.craneCode,
      currentStatus: row.currentStatus,
      currentLocation: row.currentLocation,
      stateCode: row.stateCode,
      capacityT: Number(row.capacityT),
      ...pinOf(row),
    },
    craneId: row.id,
    actor: auditActor(actor),
    onBehalfOfVendor: onBehalf,
  });

  // Push the new crane to Salesforce (queued; no-ops when not configured).
  // Bulk import sets skipSalesforce and dispatches one batched event instead.
  if (!options?.skipSalesforce) {
    await dispatchCraneEvent({
      type: "crane_created",
      crane: { ...row, stateName: row.state?.name ?? row.stateCode },
      vendor: row.vendor,
      actor: auditActor(actor),
    });
  }

  return await toView(row);
}

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------

/**
 * Lists cranes.
 *
 * `scopeVendorId` is the caller's resolved scope, computed by the controller
 * with the shared `vendorScopeOf` helper. It is passed in rather than read from
 * the query here so there is exactly one place that decides what a caller may
 * narrow to.
 */
/**
 * The `status` filter of the crane list, matched against the status the screens
 * read (effectiveCraneStatus), not the stored column: a booking covering today
 * reads Reserved whatever the vendor last set, and a stored Reserved whose
 * booking starts later reads Available until that booking.
 */
function effectiveStatusFilter(status: CraneStatus): Prisma.CraneWhereInput {
  const today = todayUtcMidnight();
  const active = { status: ReservationStatus.ACTIVE };
  const covering = {
    reservations: {
      some: { ...active, startDate: { lte: today }, endDate: { gte: today } },
    },
  };
  const noCovering = {
    reservations: {
      none: { ...active, startDate: { lte: today }, endDate: { gte: today } },
    },
  };
  const future = {
    reservations: { some: { ...active, startDate: { gt: today } } },
  };
  const noFuture = {
    reservations: { none: { ...active, startDate: { gt: today } } },
  };
  if (status === CraneStatus.RESERVED) {
    return {
      OR: [covering, { AND: [{ currentStatus: CraneStatus.RESERVED }, noFuture] }],
    };
  }
  if (status === CraneStatus.AVAILABLE) {
    return {
      AND: [
        noCovering,
        {
          OR: [
            { currentStatus: CraneStatus.AVAILABLE },
            { AND: [{ currentStatus: CraneStatus.RESERVED }, future] },
          ],
        },
      ],
    };
  }
  return { AND: [{ currentStatus: status }, noCovering] };
}

export async function listCranes(
  rawQuery: unknown,
  actor: Actor,
  scopeVendorId: string | null,
) {
  const parsed = listCranesQuerySchema.safeParse(rawQuery ?? {});
  if (!parsed.success) throw parsed.error;
  const query = parsed.data as ListCranesQuery;

  const isVendor = actor.role === "vendor_user";
  // A vendor is pinned to their own rows. An internal caller may narrow to one
  // vendor, or pass null to mean every approved vendor.
  const vendorId = isVendor ? requireVendorId(actor) : scopeVendorId;

  if (!isVendor && !can(actor.role, "fleet:view_all")) {
    throw AppError.forbidden(
      "You do not have permission to view vendor fleets",
    );
  }

  const rows = await prisma.crane.findMany({
    where: {
      ...(vendorId ? { vendorId } : {}),
      ...(isVendor ? {} : { vendor: { onboardingStatus: "APPROVED" } }),
      // Wrapped in AND so it never collides with the search clause's OR.
      ...(query.status ? { AND: [effectiveStatusFilter(query.status)] } : {}),
      ...(query.typeOfCraneCode
        ? { typeOfCraneCode: query.typeOfCraneCode }
        : {}),
      ...(query.stateCode ? { stateCode: query.stateCode } : {}),
      ...(query.includeInactive ? {} : { isActive: true }),
      ...(query.search
        ? {
            OR: [
              { craneCode: { contains: query.search, mode: "insensitive" } },
              {
                serialRegistrationNo: {
                  contains: query.search,
                  mode: "insensitive",
                },
              },
              {
                currentLocation: {
                  contains: query.search,
                  mode: "insensitive",
                },
              },
              { make: { contains: query.search, mode: "insensitive" } },
              { model: { contains: query.search, mode: "insensitive" } },
            ],
          }
        : {}),
    },
    orderBy: [{ currentStatus: "asc" }, { updatedAt: "desc" }],
    select: { ...CRANE_SELECT, vendor: { select: { name: true } } },
  });

  const reservationMap = await activeReservationsByCrane(rows.map((row) => row.id));
  return Promise.all(rows.map((row) => toView(row, reservationMap.get(row.id) ?? [])));
}

export interface UpcomingReservation {
  id: string;
  /** BOOKED by an award; BLOCKED by the vendor or SML (maintenance, own use). */
  type: "BOOKED" | "BLOCKED";
  /** Running today, or still to start. */
  state: "ongoing" | "upcoming";
  startDate: string;
  endDate: string;
  rfq: { id: string; rfqNumber: string; siteLocation: string; siteStateName: string | null } | null;
  /** SML's enquiry behind the booking. Never sent to a vendor: enquiries are internal. */
  enquiry: { id: string; enquiryNo: string; lineNo: number } | null;
  rentalRate: number | null;
  rateBasis: "PER_DAY" | "PER_MONTH" | null;
}

/**
 * Everything that holds this crane from today on: awarded bookings and blocked
 * periods, soonest first, with no horizon. A vendor sees only its own crane.
 */
export async function craneUpcomingReservations(
  actor: Actor,
  craneId: string,
): Promise<{ reservations: UpcomingReservation[] }> {
  await loadScoped(actor, craneId);
  const today = todayUtcMidnight();
  const rows = await prisma.reservation.findMany({
    where: { craneId, status: ReservationStatus.ACTIVE, endDate: { gte: today } },
    orderBy: { startDate: "asc" },
    select: {
      id: true,
      type: true,
      startDate: true,
      endDate: true,
      rfq: {
        select: { id: true, rfqNumber: true, siteLocation: true, siteState: { select: { name: true } } },
      },
      quotation: { select: { rentalRate: true, rateBasis: true } },
      enquiryLine: { select: { lineNo: true, enquiry: { select: { id: true, enquiryNo: true } } } },
    },
  });

  const internal = actor.role !== "vendor_user";
  return {
    reservations: rows.map((row) => ({
      id: row.id,
      type: row.type,
      state: row.startDate > today ? "upcoming" : "ongoing",
      startDate: row.startDate.toISOString(),
      endDate: row.endDate.toISOString(),
      rfq: row.rfq
        ? {
            id: row.rfq.id,
            rfqNumber: row.rfq.rfqNumber,
            siteLocation: row.rfq.siteLocation,
            siteStateName: row.rfq.siteState?.name ?? null,
          }
        : null,
      enquiry:
        internal && row.enquiryLine
          ? {
              id: row.enquiryLine.enquiry.id,
              enquiryNo: row.enquiryLine.enquiry.enquiryNo,
              lineNo: row.enquiryLine.lineNo,
            }
          : null,
      rentalRate: row.quotation ? Number(row.quotation.rentalRate) : null,
      rateBasis: row.quotation?.rateBasis ?? null,
    })),
  };
}

export async function getCraneDetail(actor: Actor, craneId: string) {
  const row = await prisma.crane.findFirst({
    where: {
      id: craneId,
      ...(actor.role === "vendor_user"
        ? { vendorId: requireVendorId(actor) }
        : {}),
      ...(actor.role === "vendor_user"
        ? {}
        : { vendor: { onboardingStatus: "APPROVED" } }),
    },
    select: {
      ...CRANE_SELECT,
      vendor: { select: { id: true, name: true, onboardingStatus: true } },
    },
  });
  if (!row) throw AppError.notFound("Crane not found");
  const reservations = await prisma.reservation.findMany({
    where: { craneId, status: ReservationStatus.ACTIVE },
    select: { type: true, startDate: true, endDate: true },
  });
  return await toView(row, reservations);
}

// ---------------------------------------------------------------------------
// Update
// ---------------------------------------------------------------------------

/**
 * The site of the RFQ this crane is booked on.
 *
 * An award creates a reservation carrying its RFQ. With several, the one running
 * today wins, then the next to start, then the most recent. `null` when the crane
 * has no booking that came from an award, in which case there is nothing to move
 * it to.
 */
async function rfqSiteFor(craneId: string) {
  const rows = await prisma.reservation.findMany({
    where: {
      craneId,
      status: ReservationStatus.ACTIVE,
      rfqId: { not: null },
    },
    orderBy: { startDate: "asc" },
    select: {
      startDate: true,
      endDate: true,
      rfq: {
        select: {
          siteLocation: true,
          siteStateCode: true,
          sitePincode: true,
        },
      },
    },
  });

  const now = Date.now();
  const pick =
    rows.find((r) => r.startDate.getTime() <= now && r.endDate.getTime() >= now) ??
    rows.find((r) => r.startDate.getTime() > now) ??
    rows[rows.length - 1];

  const rfq = pick?.rfq;
  if (!rfq) return null;
  return {
    location: rfq.siteLocation,
    stateCode: rfq.siteStateCode,
    pincode: rfq.sitePincode,
    // Left empty so resolveCoordinates geocodes the site when the crane is
    // deployed, giving the crane its own confirmed place.
    latitude: null,
    longitude: null,
  };
}

export async function updateCrane(
  craneId: string,
  rawInput: unknown,
  actor: Actor,
) {
  const parsed = updateCraneSchema.safeParse(rawInput);
  if (!parsed.success) throw parsed.error;
  const input = parsed.data as UpdateCraneInput;

  const existing = await loadScoped(actor, craneId);
  const onBehalf = onBehalfOf(actor, existing);

  if (input.currentStatus) assertVendorStatus(input.currentStatus);

  await assertReferences(input);
  assertListedCity(input, existing);
  await assertNoDuplicate(
    existing.vendorId,
    input.serialRegistrationNo,
    craneId,
  );

  const nextStatus = input.currentStatus ?? existing.currentStatus;
  // The flag can only be on while the crane is reserved. Leaving RESERVED drops
  // it automatically, even if an older client kept sending the old value.
  const nextDeployed =
    (input.isDeployed ?? existing.isDeployed) && isReservedStatus(nextStatus);

  // Deployed means "on site": turning the flag on copies the booked RFQ's site
  // (city, state, pincode) onto the crane, whoever makes the change and whatever
  // location they typed. An ordinary edit of an already deployed crane leaves
  // its location alone. The old pin is cleared so it is geocoded from the new
  // site rather than left pointing at the previous one.
  if (nextDeployed && !existing.isDeployed) {
    const site = await rfqSiteFor(craneId);
    if (!site) {
      throw AppError.badRequest(
        "This crane is not booked on an RFQ, so there is no site to deploy it to",
      );
    }
    input.currentLocation = site.location;
    input.stateCode = site.stateCode;
    input.pincode = site.pincode;
    input.latitude = site.latitude;
    input.longitude = site.longitude;
  }

  const availableFrom = resolveAvailableFrom(
    nextStatus,
    input.availableFrom,
    existing.availableFrom,
  );

  // The comparison needs the pre-change location text, so it is read alongside
  // the coordinates rather than from the narrow select above.
  const before = await prisma.crane.findUniqueOrThrow({
    where: { id: craneId },
    select: {
      currentLocation: true,
      stateCode: true,
      pincode: true,
      latitude: true,
      longitude: true,
      coordinateSource: true,
      geocodedBy: true,
      geocodedAt: true,
    },
  });

  const coordinates = await resolveCoordinates(before, input);

  const statusOrLocationChanged =
    input.currentStatus !== undefined ||
    nextDeployed !== existing.isDeployed ||
    input.currentLocation !== before.currentLocation ||
    input.stateCode !== before.stateCode ||
    (input.pincode ?? null) !== (before.pincode ?? null) ||
    (input.availableFrom !== undefined &&
      (input.availableFrom?.getTime() ?? null) !==
        (existing.availableFrom?.getTime() ?? null));

  const now = new Date();

  await invalidateCachedDistancesIfMoved(existing, coordinates);

  const row = await prisma.crane.update({
    where: { id: craneId },
    data: {
      typeOfCraneCode: input.typeOfCraneCode,
      capacityT: input.capacityT,
      currentStatus: nextStatus,
      isDeployed: nextDeployed,
      currentLocation: input.currentLocation,
      stateCode: input.stateCode,
      make: input.make,
      model: input.model,
      yom: input.yom,
      modelReviewNote: await modelReviewNoteOf({
        make: input.make,
        model: input.model,
        typeOfCraneCode: input.typeOfCraneCode,
        capacityT: input.capacityT,
        excludeCraneId: craneId,
      }),
      mainBoomM: input.mainBoomM,
      fixedJibM: input.fixedJibM,
      luffingJibM: input.luffingJibM,
      windJibM: input.windJibM,
      serialRegistrationNo: input.serialRegistrationNo,
      pincode: input.pincode,
      ...coordinates,
      availableFrom,
      // Brief D1: an SML edit marks the crane "updated on behalf"; the vendor's
      // own next edit clears the mark.
      // Only bumped when something the clock measures actually moved, so a
      // "confirm still accurate" tap and a spec-sheet edit do not reset it.
      ...(statusOrLocationChanged ? { statusUpdatedAt: now } : {}),
      updatedBy: actor.id,
    },
    select: {
      ...CRANE_SELECT,
      vendor: { select: { name: true, vendorCode: true } },
      typeOfCrane: { select: { code: true, name: true } },
      state: { select: { code: true, name: true } },
    },
  });

  // Audit on the fields brief 5.2 names: status and location moves.
  const change = diff(
    {
      currentStatus: existing.currentStatus,
      isDeployed: existing.isDeployed,
      currentLocation: existing.currentLocation,
      stateCode: existing.stateCode,
      availableFrom: existing.availableFrom,
      ...pinOf(existing),
    },
    {
      currentStatus: row.currentStatus,
      isDeployed: row.isDeployed,
      currentLocation: row.currentLocation,
      stateCode: row.stateCode,
      availableFrom: row.availableFrom,
      ...pinOf(row),
    },
    [...AUDITED_MOVE_FIELDS, ...AUDITED_PIN_FIELDS],
  );

  if (change) {
    await recordAudit({
      entity: "crane",
      entityId: craneId,
      action: "crane_updated",
      oldValue: change.oldValue,
      newValue: change.newValue,
      craneId,
      actor: auditActor(actor),
      onBehalfOfVendor: onBehalf,
    });
  }

  // Push the updated crane to Salesforce (queued; no-ops when not configured).
  await dispatchCraneEvent({
    type: "crane_updated",
    crane: { ...row, stateName: row.state?.name ?? row.stateCode },
    vendor: row.vendor,
    actor: auditActor(actor),
  });

  return await toView(row);
}

/**
 * The one-step quick action from brief 7.4: status and location together.
 *
 * Reads the existing crane and routes through `updateCrane` so there is one
 * implementation of the status rules, one geocode decision and one audit shape.
 * That matters more than the saving: two implementations of "set RESERVED" is how
 * the available_from rule ends up enforced in one and forgotten in the other.
 */
export async function quickUpdateCrane(
  craneId: string,
  rawInput: unknown,
  actor: Actor,
) {
  const parsed = quickUpdateSchema.safeParse(rawInput);
  if (!parsed.success) throw parsed.error;
  const quick = parsed.data as QuickUpdateInput;

  const existing = await loadScoped(actor, craneId);

  return updateCrane(
    craneId,
    {
      typeOfCraneCode: existing.typeOfCraneCode,
      capacityT: Number(existing.capacityT),
      currentLocation: quick.currentLocation,
      stateCode: quick.stateCode,
      make: existing.make,
      model: existing.model,
      yom: existing.yom,
      mainBoomM:
        existing.mainBoomM === null ? undefined : Number(existing.mainBoomM),
      fixedJibM:
        existing.fixedJibM === null ? undefined : Number(existing.fixedJibM),
      luffingJibM:
        existing.luffingJibM === null
          ? undefined
          : Number(existing.luffingJibM),
      windJibM:
        existing.windJibM === null ? undefined : Number(existing.windJibM),
      serialRegistrationNo: existing.serialRegistrationNo,
      craneCode: existing.craneCode,
      pincode: quick.pincode,
      // Undefined rather than null: null would read as "clear the pin" and wipe
      // a good one whenever the vendor only changed the status.
      latitude: quick.latitude ?? undefined,
      longitude: quick.longitude ?? undefined,
      currentStatus: quick.currentStatus,
      availableFrom: quick.availableFrom,
      isDeployed: quick.isDeployed,
    },
    actor,
  );
}

/**
 * "Duplicate this crane" (brief 7.4): a prefill for a new entry, not a copy.
 *
 * The serial is deliberately left blank. It is the one field that cannot be
 * reused — it is unique among the vendor's active cranes — so copying it would
 * produce a form that fails on submit for a reason the vendor did not cause.
 */
export async function duplicateCranePrefill(actor: Actor, craneId: string) {
  const row = await loadScoped(actor, craneId);
  return {
    typeOfCraneCode: row.typeOfCraneCode,
    capacityT: Number(row.capacityT),
    make: row.make,
    model: row.model,
    yom: row.yom,
    modelReviewNote: row.modelReviewNote ?? null,
    mainBoomM: row.mainBoomM === null ? null : Number(row.mainBoomM),
    fixedJibM: row.fixedJibM === null ? null : Number(row.fixedJibM),
    luffingJibM: row.luffingJibM === null ? null : Number(row.luffingJibM),
    windJibM: row.windJibM === null ? null : Number(row.windJibM),
    // A new crane starts AVAILABLE and never inherits a deployment: it has no
    // booking of its own, so the create schema would reject that state.
    currentStatus: "AVAILABLE" as const,
    serialRegistrationNo: "",
    currentLocation: row.currentLocation,
    stateCode: row.stateCode,
    pincode: row.pincode,
    // Told to the form so it can say the chart will come along; the file itself
    // is copied by `copyLoadChart` once the new crane exists.
    loadChart: row.loadChartFileName
      ? {
          fileName: row.loadChartFileName,
          mimeType: row.loadChartMimeType ?? "application/octet-stream",
          sizeBytes: row.loadChartSizeBytes ?? null,
        }
      : null,
  };
}

/**
 * "Duplicate this crane" also duplicates its load chart. The new crane gets its
 * own stored file, not a pointer to the original's, so replacing or removing
 * one crane's chart can never take the other's with it.
 *
 * Both cranes go through `loadScoped`, and they must belong to the same vendor:
 * a chart is never copied across vendors.
 */
export async function copyLoadChart(
  targetCraneId: string,
  sourceCraneId: string,
  actor: Actor,
) {
  const target = await loadScoped(actor, targetCraneId);
  const source = await loadScoped(actor, sourceCraneId);

  if (target.vendorId !== source.vendorId) {
    throw AppError.badRequest("A load chart can only be copied between cranes of the same vendor");
  }
  if (!source.loadChartFileRef) {
    throw AppError.notFound("The crane being copied has no load chart");
  }

  const buffer = await storage().read(source.loadChartFileRef);
  const stored = await storage().save(buffer, {
    fileName: source.loadChartFileName ?? "load-chart",
    mimeType: source.loadChartMimeType ?? "application/octet-stream",
    scope: `vendors/${target.vendorId}/cranes/${targetCraneId}`,
  });

  const previousRef = target.loadChartFileRef;

  const row = await prisma.crane.update({
    where: { id: targetCraneId },
    data: {
      loadChartFileRef: stored.fileRef,
      loadChartFileName: stored.fileName,
      loadChartMimeType: stored.mimeType,
      loadChartSizeBytes: stored.sizeBytes,
      updatedBy: actor.id,
    },
    select: { ...CRANE_SELECT, vendor: { select: { name: true } } },
  });

  if (previousRef && previousRef !== stored.fileRef) {
    try {
      await storage().remove(previousRef);
    } catch (err) {
      console.error("[crane] could not remove the replaced load chart", err);
    }
  }

  await recordAudit({
    entity: "crane",
    entityId: targetCraneId,
    action: "crane_load_chart_copied",
    newValue: {
      fileName: stored.fileName,
      sizeBytes: stored.sizeBytes,
      copiedFromCraneId: sourceCraneId,
    },
    craneId: targetCraneId,
    actor: auditActor(actor),
  });

  return await toView(row);
}

/**
 * "Confirm still accurate" (brief 6.5): refreshes the update timestamp and
 * changes nothing else. No audit row for the data, because no data moved — but
 * the confirmation itself is worth recording.
 */
export async function confirmCraneAccurate(craneId: string, actor: Actor) {
  const existing = await loadScoped(actor, craneId);
  const onBehalf = onBehalfOf(actor, existing);
  const now = new Date();

  // Confirming a crane that still has no map pin is a chance to place it: the
  // location text is what the vendor just vouched for.
  let pin: CoordinateFields | null = null;
  if (existing.latitude === null || existing.longitude === null) {
    const lookup = await tryGeocode({
      location: existing.currentLocation,
      state: existing.stateCode,
      pincode: existing.pincode,
    });
    if (lookup.ok) {
      pin = {
        latitude: lookup.point.lat,
        longitude: lookup.point.lng,
        coordinateSource: "auto",
        geocodedBy: lookup.provider,
        geocodedAt: now,
      };
    }
  }

  const row = await prisma.crane.update({
    where: { id: craneId },
    data: {
      statusUpdatedAt: now,
      updatedBy: actor.id,
      ...(pin ?? {}),
    },
    select: { ...CRANE_SELECT, vendor: { select: { name: true } } },
  });

  await recordAudit({
    entity: "crane",
    entityId: craneId,
    action: "crane_confirmed_accurate",
    newValue: { statusUpdatedAt: now.toISOString(), ...(pin ? pinOf(row) : {}) },
    craneId,
    actor: auditActor(actor),
    onBehalfOfVendor: onBehalf,
  });

  return await toView(row);
}

// ---------------------------------------------------------------------------
// Deactivate
// ---------------------------------------------------------------------------

/**
 * Soft delete (brief 7.4). Cranes are never hard-deleted: quotations and audit
 * rows point at them, and the history of a hired crane has to stay readable.
 */
export async function deactivateCrane(craneId: string, actor: Actor) {
  const existing = await loadScoped(actor, craneId);
  const onBehalf = onBehalfOf(actor, existing);
  if (!existing.isActive) return await toView(existing);

  // A deactivated crane drops out of the fleet, so it must not still be booked
  // or have a quote in progress: either would be left pointing at a crane
  // nobody can see.
  const booking = await prisma.reservation.findFirst({
    where: {
      craneId,
      type: ReservationType.BOOKED,
      status: ReservationStatus.ACTIVE,
      endDate: { gte: todayUtcMidnight() },
    },
    orderBy: { endDate: "desc" },
    select: { endDate: true },
  });
  if (booking) {
    throw AppError.conflict(
      `This crane is booked until ${formatDate(booking.endDate)}, so it can't be deactivated yet`,
    );
  }
  const openQuotes = await prisma.quoteThread.count({
    where: {
      craneId,
      status: {
        in: [ThreadStatus.WAITING_FOR_VENDOR, ThreadStatus.WAITING_FOR_SML, ThreadStatus.VENDOR_ACCEPTED],
      },
      rfq: { status: { in: [RfqStatus.DRAFT, RfqStatus.OPEN] } },
    },
  });
  if (openQuotes > 0) {
    throw AppError.conflict(
      `This crane has ${openQuotes} quote${openQuotes === 1 ? "" : "s"} in progress, so it can't be deactivated until ${openQuotes === 1 ? "that quote is" : "they are"} closed`,
    );
  }

  const row = await prisma.crane.update({
    where: { id: craneId },
    data: { isActive: false, updatedBy: actor.id },
    select: { ...CRANE_SELECT, vendor: { select: { name: true } } },
  });

  await recordAudit({
    entity: "crane",
    entityId: craneId,
    action: "crane_deactivated",
    oldValue: { isActive: true },
    newValue: { isActive: false },
    craneId,
    actor: auditActor(actor),
    onBehalfOfVendor: onBehalf,
  });

  return await toView(row);
}

/** The way back from a mistaken deactivation. */
export async function reactivateCrane(craneId: string, actor: Actor) {
  const existing = await loadScoped(actor, craneId);
  const onBehalf = onBehalfOf(actor, existing);
  if (existing.isActive) return await toView(existing);

  // Reactivating puts the crane back under the duplicate rule, which is the
  // point at which the partial unique index can bite.
  await assertNoDuplicate(
    existing.vendorId,
    existing.serialRegistrationNo,
    craneId,
  );

  const row = await prisma.crane.update({
    where: { id: craneId },
    data: { isActive: true, updatedBy: actor.id },
    select: { ...CRANE_SELECT, vendor: { select: { name: true } } },
  });

  await recordAudit({
    entity: "crane",
    entityId: craneId,
    action: "crane_reactivated",
    oldValue: { isActive: false },
    newValue: { isActive: true },
    craneId,
    actor: auditActor(actor),
    onBehalfOfVendor: onBehalf,
  });

  return await toView(row);
}

// ---------------------------------------------------------------------------
// Load chart
// ---------------------------------------------------------------------------

/**
 * Attaches or replaces a crane's load chart (brief 5.2). Optional on the crane,
 * but required later when a quote is submitted against it (brief 6.7).
 *
 * The previous file is removed after the row is repointed, so a failed write
 * never leaves the crane without a chart it used to have.
 */
export async function uploadLoadChart(
  craneId: string,
  file: ValidatedUpload,
  actor: Actor,
) {
  const existing = await loadScoped(actor, craneId);

  const stored = await storage().save(file.buffer, {
    fileName: file.fileName,
    mimeType: file.mimeType,
    scope: `vendors/${existing.vendorId}/cranes/${craneId}`,
  });

  const previousRef = existing.loadChartFileRef;

  const row = await prisma.crane.update({
    where: { id: craneId },
    data: {
      loadChartFileRef: stored.fileRef,
      loadChartFileName: stored.fileName,
      loadChartMimeType: stored.mimeType,
      loadChartSizeBytes: stored.sizeBytes,
      updatedBy: actor.id,
    },
    select: { ...CRANE_SELECT, vendor: { select: { name: true } } },
  });

  if (previousRef && previousRef !== stored.fileRef) {
    try {
      await storage().remove(previousRef);
    } catch (err) {
      // A leftover file is untidy, not harmful; failing the request here would
      // tell the vendor their upload did not work when it did.
      console.error("[crane] could not remove the replaced load chart", err);
    }
  }

  await recordAudit({
    entity: "crane",
    entityId: craneId,
    action: "crane_load_chart_uploaded",
    newValue: { fileName: stored.fileName, sizeBytes: stored.sizeBytes },
    craneId,
    actor: auditActor(actor),
  });

  return await toView(row);
}

/** Downloads a load chart. Scoped exactly like the crane itself. */
export async function readLoadChart(actor: Actor, craneId: string) {
  const row = await loadScoped(actor, craneId);
  if (!row.loadChartFileRef)
    throw AppError.notFound("This crane has no load chart");
  const buffer = await storage().read(row.loadChartFileRef);
  return {
    buffer,
    fileName: row.loadChartFileName ?? "load-chart",
    mimeType: row.loadChartMimeType ?? "application/octet-stream",
  };
}

