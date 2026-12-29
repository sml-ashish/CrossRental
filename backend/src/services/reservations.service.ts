import { prisma } from "../lib/database";
import type { Prisma } from "../generated/prisma/client";
import { AppError } from "../middleware/errorHandler";
import { recordAudit } from "./audit.service";
import { formatCapacityT, formatDate } from "../lib/emailFormat";
import { sendTemplate, optionalBlock } from "./email.service";
import type { AuthedRequest } from "../middleware/auth";
import {
  createBlockedReservationSchema,
  releaseReservationSchema,
  listReservationsQuerySchema,
  calendarQuerySchema,
  toUtcMidnight,
  type CreateBlockedReservationInput,
  type ReleaseReservationInput,
  type ListReservationsQuery,
  type CalendarQuery,
} from "../validation/reservationFields";
import {
  CraneStatus,
  DurationUnit,
  ReservationStatus,
  ReservationType,
} from "../generated/prisma/client";

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * Reservations (brief 5.3 / 6.1, phase B).
 *
 * A reservation is the dated commitment a crane carries. The whole point of the
 * entity is that the commitment is a fact about a period, not a flag on the
 * crane: the same crane can be booked for March and free in April, and the
 * database refuses two ACTIVE reservations that overlap in time (the
 * `reservations_active_no_overlap` exclusion constraint), transaction or not.
 *
 * There is one vocabulary for what a crane is doing: the five crane statuses
 * (the seven crane statuses). A booking reads as
 * Reserved and an admin's manual hold reads as Under maintenance; nothing else
 * (no Booked, Hired, Blocked or Free) is shown. `isLiveBooking` is the single
 * place that decides whether a booking still commits the crane, so the
 * dashboard, the crane list and the admin screen cannot disagree.
 *
 * Vendors never write here. There is no vendor route, no vendor capability and
 * no branch in this file a vendor can reach: an award creates a reservation,
 * an admin blocks or releases one, and a vendor only sees the Reserved it implies.
 */

export interface ReservationActor {
  id: string;
  email: string;
  role: AuthedRequest["user"]["role"];
  vendorId: string | null;
}

function auditActor(actor: ReservationActor): AuthedRequest["user"] {
  return {
    id: actor.id,
    email: actor.email,
    role: actor.role,
    vendorId: actor.vendorId,
  } as AuthedRequest["user"];
}

/** Reading reservations is SML-side work; a vendor reads their own crane list. */
function assertInternal(actor: ReservationActor): void {
  if (actor.role !== "admin_user" && actor.role !== "sales_user") {
    throw AppError.forbidden("Only SML staff can work with reservations");
  }
}

/** Writing one — blocking or releasing — is an admin decision. */
function assertAdmin(actor: ReservationActor): void {
  if (actor.role !== "admin_user") {
    throw AppError.forbidden("Only an SML administrator can change a reservation");
  }
}

/**
 * Whether a reservation is a booking that still commits the crane: an active
 * BOOKED row whose window has not passed. Such a booking reads as Reserved.
 */
export function isLiveBooking(
  reservation: { type: ReservationType; status: ReservationStatus; endDate: Date },
  now: Date,
): boolean {
  return (
    reservation.type === ReservationType.BOOKED &&
    reservation.status === ReservationStatus.ACTIVE &&
    reservation.endDate.getTime() >= toUtcMidnight(now).getTime()
  );
}

/**
 * The status a crane reads as **today**, derived from its reservations rather
 * than stored (brief 6.1: the commitment is the reservation, never a status
 * write). A booking covering today reads Reserved (a manual hold reads Under
 * maintenance); a crane whose stored status is Reserved only because an award
 * marked it — its booking starts later — reads Available until the day before
 * that booking. Every other stored status is the vendor's own word and stands.
 *
 * `reservations` must be the crane's ACTIVE reservations, not only the ones
 * overlapping some screen's date range.
 */
export function effectiveCraneStatus(
  crane: { currentStatus: string },
  reservations: Array<{ type: ReservationType; startDate: Date; endDate: Date }>,
  now: Date,
): CraneStatus {
  const todayMs = toUtcMidnight(now).getTime();
  const covering = reservations.find(
    (reservation) =>
      reservation.startDate.getTime() <= todayMs &&
      reservation.endDate.getTime() >= todayMs,
  );
  if (covering) {
    return covering.type === ReservationType.BLOCKED
      ? CraneStatus.UNDER_MAINTENANCE
      : CraneStatus.RESERVED;
  }
  if (
    crane.currentStatus === CraneStatus.RESERVED &&
    reservations.some((reservation) => reservation.startDate.getTime() > todayMs)
  ) {
    return CraneStatus.AVAILABLE;
  }
  return crane.currentStatus as CraneStatus;
}

const RESERVATION_SELECT = {
  id: true,
  craneId: true,
  startDate: true,
  endDate: true,
  type: true,
  status: true,
  rfqId: true,
  quotationId: true,
  createdById: true,
  releasedById: true,
  releasedAt: true,
  releaseReason: true,
  createdAt: true,
  updatedAt: true,
  crane: {
    select: {
      id: true,
      vendorId: true,
      serialRegistrationNo: true,
      craneCode: true,
      capacityT: true,
      typeOfCrane: { select: { name: true } },
      vendor: { select: { id: true, name: true, email: true } },
    },
  },
  rfq: { select: { rfqNumber: true } },
  createdBy: { select: { email: true } },
  releasedBy: { select: { email: true } },
} as const;

type ReservationRow = Prisma.ReservationGetPayload<{
  select: typeof RESERVATION_SELECT;
}>;

export interface ReservationView {
  id: string;
  craneId: string;
  craneLabel: string;
  vendorId: string;
  vendorName: string;
  startDate: string;
  endDate: string;
  type: ReservationType;
  status: ReservationStatus;
  rfqId: string | null;
  rfqNumber: string | null;
  quotationId: string | null;
  createdById: string | null;
  createdByName: string | null;
  releasedById: string | null;
  releasedByName: string | null;
  releasedAt: string | null;
  releaseReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export function craneLabelOf(crane: {
  typeOfCrane: { name: string } | null;
  capacityT: unknown;
  serialRegistrationNo: string;
  craneCode: string;
}): string {
  return `${crane.craneCode} · ${crane.typeOfCrane?.name ?? "Crane"} ${formatCapacityT(Number(crane.capacityT))} — ${crane.serialRegistrationNo}`;
}

function toView(row: ReservationRow): ReservationView {
  return {
    id: row.id,
    craneId: row.craneId,
    craneLabel: craneLabelOf(row.crane),
    vendorId: row.crane.vendorId,
    vendorName: row.crane.vendor.name ?? "The vendor",
    startDate: row.startDate.toISOString(),
    endDate: row.endDate.toISOString(),
    type: row.type,
    status: row.status,
    rfqId: row.rfqId,
    rfqNumber: row.rfq?.rfqNumber ?? null,
    quotationId: row.quotationId,
    createdById: row.createdById,
    createdByName: row.createdBy?.email ?? null,
    releasedById: row.releasedById,
    releasedByName: row.releasedBy?.email ?? null,
    releasedAt: row.releasedAt?.toISOString() ?? null,
    releaseReason: row.releaseReason,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** The RFQ fields a reservation window is derived from (brief 5.4/6.7). */
export interface RfqWindowInput {
  requiredStartDate: Date;
  durationValue: unknown;
  durationUnit: DurationUnit;
  startDateTbc?: boolean;
}

/**
 * Adds the enquiry's duration as calendar time, not billing time.
 *
 * Pricing may convert a month to 30 days or to the RFQ's working-days figure;
 * a booking may not. "Two months" means two calendar months here, clamped to
 * the end of a shorter month, and "two days" means two calendar days.
 */
function addEnquiryDuration(start: Date, value: unknown, unit: DurationUnit): Date {
  const raw = Number(value);
  if (!Number.isFinite(raw)) {
    throw AppError.badRequest("This enquiry has no usable duration for a reservation");
  }
  const units = Math.max(1, Math.ceil(raw));

  if (unit === DurationUnit.MONTHS) {
    const firstOfTarget = new Date(
      Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + units, 1),
    );
    const daysInTarget = new Date(
      Date.UTC(firstOfTarget.getUTCFullYear(), firstOfTarget.getUTCMonth() + 1, 0),
    ).getUTCDate();
    firstOfTarget.setUTCDate(Math.min(start.getUTCDate(), daysInTarget));
    return firstOfTarget;
  }
  return new Date(start.getTime() + units * MS_PER_DAY);
}

/**
 * The reservation window an RFQ's dates describe.
 *
 * `start` is the enquiry's required start date, `end` is the last booked day,
 * and `availableFrom` is the first day the crane is free again. Keeping the
 * release date separate matters: an inclusive 2-day booking from the 1st ends
 * on the 2nd, but the crane is available from the 3rd.
 *
 * Returns `null` when the RFQ's start date is TBC: there is no date to derive a
 * window from, so callers treat such an RFQ as having no fixed window to clash
 * against rather than guessing one (brief C3 threads the notice through the
 * picker).
 */
export function reservationWindowForRfq(
  rfq: RfqWindowInput,
): { start: Date; end: Date; availableFrom: Date } | null {
  if (rfq.startDateTbc) return null;
  const start = toUtcMidnight(rfq.requiredStartDate);
  const availableFrom = addEnquiryDuration(start, rfq.durationValue, rfq.durationUnit);
  const end = new Date(availableFrom.getTime() - MS_PER_DAY);
  return { start, end, availableFrom };
}

/**
 * The ACTIVE reservation a range would overlap, if any — the friendly check in
 * front of the database constraint. `[start, end]` is inclusive on both ends,
 * matching the constraint's `daterange(start, end+1, '[)')`. The award flow
 * (brief 6.7, phase B2) calls this before booking a crane.
 */
export async function findOverlappingReservation(
  craneId: string,
  start: Date,
  end: Date,
  excludeId?: string,
) {
  return prisma.reservation.findFirst({
    where: {
      craneId,
      status: ReservationStatus.ACTIVE,
      ...(excludeId ? { id: { not: excludeId } } : {}),
      startDate: { lte: end },
      endDate: { gte: start },
    },
    select: { id: true, startDate: true, endDate: true, type: true },
  });
}

export async function listReservations(
  raw: unknown,
  actor: ReservationActor,
): Promise<ReservationView[]> {
  assertInternal(actor);
  const query: ListReservationsQuery = listReservationsQuerySchema.parse(raw ?? {});
  const now = new Date();

  const rows = await prisma.reservation.findMany({
    where: {
      ...(query.status ? { status: query.status } : {}),
      ...(query.type ? { type: query.type } : {}),
      ...(query.craneId ? { craneId: query.craneId } : {}),
      ...(query.vendorId ? { crane: { vendorId: query.vendorId } } : {}),
    },
    select: RESERVATION_SELECT,
    orderBy: [{ startDate: "asc" }, { createdAt: "asc" }],
  });

  return rows.map((row) => toView(row));
}

// --- booking calendar (BPD 5.12 / 6.17, P2 section 3) ---------------------

/** A calendar day reads as one of the five crane statuses, nothing else. */
export type CalendarDayState = CraneStatus;

export interface CalendarDay {
  date: string;
  state: CalendarDayState;
  /** The reservation that produced the day's state, if any. */
  reservationId: string | null;
}

export interface CalendarCrane {
  craneId: string;
  craneLabel: string;
  /** The equipment / serial registration number, for RFQ request dialogs. */
  serialRegistrationNo: string;
  craneCode: string;
  vendorId: string;
  vendorName: string;
  craneTypeCode: string;
  craneTypeName: string;
  capacityT: number;
  stateCode: string;
  stateName: string;
  currentLocation: string;
  currentStatus: CraneStatus;
  days: CalendarDay[];
}

export interface CalendarView {
  from: string;
  to: string;
  /** The column headers: one entry per day in the range. */
  days: string[];
  cranes: CalendarCrane[];
}

/**
 * A day's state on the calendar, always one of the five crane statuses.
 *
 * Reservations win: a booking reads RESERVED and an admin's manual hold
 * (a BLOCKED reservation, used for maintenance windows) reads
 * UNDER_MAINTENANCE. A day no reservation covers reads the vendor's own status
 * from today onward, bounded by the date the status carries: Booked, On hire,
 * Under maintenance and Not available until `availableFrom`. Not available
 * without a date, Mobilization and Demobilization carry no date, so they hold
 * from today on. Past days with no
 * reservation read AVAILABLE, because no record says otherwise.
 *
 * One exception: a stored Reserved that exists only because an award marked the
 * crane — its booking starts on a later day — must not paint the days before
 * that booking. The crane is free until the reservation starts; the reservation
 * row, not the status flag, carries the commitment.
 */
function dayState(
  dateKey: string,
  reservation: { id: string; type: ReservationType } | undefined,
  crane: { currentStatus: CraneStatus; availableFrom: Date | null },
  todayKey: string,
  reservations: Array<{ startDate: Date; endDate: Date }>,
): CalendarDay {
  if (reservation) {
    const state =
      reservation.type === ReservationType.BLOCKED
        ? CraneStatus.UNDER_MAINTENANCE
        : CraneStatus.RESERVED;
    return { date: dateKey, state, reservationId: reservation.id };
  }
  const free = { date: dateKey, state: CraneStatus.AVAILABLE, reservationId: null };
  if (dateKey < todayKey) return free;
  const dayMs = new Date(`${dateKey}T00:00:00.000Z`).getTime();
  if (
    crane.currentStatus === CraneStatus.RESERVED &&
    reservations.some((entry) => entry.startDate.getTime() > dayMs)
  ) {
    return free;
  }
  const until = (date: Date | null) => date === null || dateKey < date.toISOString().slice(0, 10);
  switch (crane.currentStatus) {
    case CraneStatus.RESERVED:
    case CraneStatus.ON_RENT:
    case CraneStatus.NOT_AVAILABLE:
    case CraneStatus.UNDER_MAINTENANCE:
      return until(crane.availableFrom) ? { ...free, state: crane.currentStatus } : free;
    case CraneStatus.MOBILIZATION_IN_PROGRESS:
    case CraneStatus.DEMOBILIZATION_IN_PROGRESS:
      return { ...free, state: crane.currentStatus };
    default:
      return free;
  }
}

/**
 * The booking calendar (BPD 6.17): each crane's status, day by day, over a
 * date range, filtered by crane type, vendor,
 * region and location.
 *
 * The Reservation table is the only booking record, so the calendar is a read
 * over cranes plus their ACTIVE reservations — no separate booking store and no
 * migration of undated bookings, because none exist.
 */
export async function bookingCalendar(
  raw: unknown,
  actor: ReservationActor,
): Promise<CalendarView> {
  assertInternal(actor);
  const query: CalendarQuery = calendarQuerySchema.parse(raw ?? {});
  return buildCalendarView(query, query.vendorId ?? null);
}

/**
 * The vendor's own booking calendar: the same read as the internal screen, with
 * the vendor fixed before the query is built.
 *
 * `scopeVendorId` comes from the token, not the request, and it overrides any
 * `vendorId` the caller might pass. That is the whole isolation rule for this
 * endpoint — a vendor asking for another vendor's id still gets their own cranes,
 * because the filter is not theirs to choose. No reservation, quotation or
 * enquiry detail is exposed here: the vendor sees the day state of their own
 * cranes and nothing about who the crane is committed to.
 */
export async function vendorBookingCalendar(
  raw: unknown,
  actor: ReservationActor,
): Promise<CalendarView> {
  if (actor.role !== "vendor_user" || !actor.vendorId) {
    throw AppError.forbidden("This calendar is for vendor users");
  }
  const query: CalendarQuery = calendarQuerySchema.parse(raw ?? {});
  return buildCalendarView(query, actor.vendorId);
}

/**
 * The same calendar for an explicit set of cranes.
 *
 * Discovery's calendar tab has already worked out which cranes match its
 * filters. Re-applying those filters here would put the rules in two places
 * that could drift apart, so the caller passes ids instead: the day-state logic
 * stays in one function and the calendar cannot widen the search it illustrates.
 */
export async function calendarForCranes(
  craneIds: string[],
  from: Date,
  to: Date,
): Promise<CalendarView> {
  return buildCalendarView({ from, to }, null, craneIds);
}

async function buildCalendarView(
  query: CalendarQuery,
  scopeVendorId: string | null,
  onlyCraneIds?: string[],
): Promise<CalendarView> {
  const today = toUtcMidnight(new Date());
  const todayKey = today.toISOString().slice(0, 10);

  const dayKeys: string[] = [];
  for (
    let cursor = query.from.getTime();
    cursor <= query.to.getTime();
    cursor += 24 * 60 * 60 * 1000
  ) {
    dayKeys.push(new Date(cursor).toISOString().slice(0, 10));
  }

  const cranes = await prisma.crane.findMany({
    where: {
      isActive: true,
      ...(onlyCraneIds ? { id: { in: onlyCraneIds } } : {}),
      ...(query.craneType ? { typeOfCraneCode: query.craneType } : {}),
      ...(query.craneId ? { id: query.craneId } : {}),
      // A forced scope (the vendor's own id) always wins over a requested one.
      ...(scopeVendorId ?? query.vendorId
        ? { vendorId: scopeVendorId ?? query.vendorId }
        : {}),
      ...(query.region ? { stateCode: query.region } : {}),
      ...(query.location
        ? { currentLocation: { contains: query.location, mode: "insensitive" } }
        : {}),
    },
    select: {
      id: true,
      vendorId: true,
      serialRegistrationNo: true,
      craneCode: true,
      capacityT: true,
      currentStatus: true,
      availableFrom: true,
      currentLocation: true,
      stateCode: true,
      typeOfCraneCode: true,
      typeOfCrane: { select: { name: true } },
      state: { select: { name: true } },
      vendor: { select: { name: true } },
    },
    orderBy: [{ typeOfCraneCode: "asc" }, { capacityT: "asc" }],
  });

  const craneIds = cranes.map((crane) => crane.id);
  // Every ACTIVE reservation of these cranes, not only the ones overlapping the
  // requested range: a booking that starts after the range still decides that
  // the days before it read free (dayState) and that the crane reads Available
  // today (effectiveCraneStatus).
  const reservations = craneIds.length
    ? await prisma.reservation.findMany({
        where: {
          craneId: { in: craneIds },
          status: ReservationStatus.ACTIVE,
        },
        select: { id: true, craneId: true, type: true, startDate: true, endDate: true },
      })
    : [];

  const byCrane = new Map<string, typeof reservations>();
  for (const reservation of reservations) {
    const list = byCrane.get(reservation.craneId) ?? [];
    list.push(reservation);
    byCrane.set(reservation.craneId, list);
  }

  const result: CalendarCrane[] = cranes.map((crane) => {
    const craneReservations = byCrane.get(crane.id) ?? [];
    const days: CalendarDay[] = dayKeys.map((key) => {
      const day = new Date(`${key}T00:00:00.000Z`);
      const covering = craneReservations.find(
        (reservation) =>
          reservation.startDate.getTime() <= day.getTime() &&
          reservation.endDate.getTime() >= day.getTime(),
      );
      return dayState(key, covering, crane, todayKey, craneReservations);
    });
    return {
      craneId: crane.id,
      craneLabel: craneLabelOf(crane),
      serialRegistrationNo: crane.serialRegistrationNo,
      craneCode: crane.craneCode,
      vendorId: crane.vendorId,
      vendorName: crane.vendor.name ?? "The vendor",
      craneTypeCode: crane.typeOfCraneCode,
      craneTypeName: crane.typeOfCrane.name,
      capacityT: Number(crane.capacityT),
      stateCode: crane.stateCode,
      stateName: crane.state.name,
      currentLocation: crane.currentLocation,
      currentStatus: effectiveCraneStatus(crane, craneReservations, today),
      days,
    };
  });

  return {
    from: query.from.toISOString(),
    to: query.to.toISOString(),
    days: dayKeys,
    cranes: result,
  };
}

export async function createBlockedReservation(
  raw: unknown,
  actor: ReservationActor,
): Promise<ReservationView> {
  assertAdmin(actor);
  const input: CreateBlockedReservationInput = createBlockedReservationSchema.parse(raw);

  const crane = await prisma.crane.findUnique({
    where: { id: input.craneId },
    select: { id: true, isActive: true, vendorId: true },
  });
  if (!crane) throw AppError.notFound("That crane was not found");
  if (!crane.isActive) {
    throw AppError.conflict("That crane is deactivated and cannot be reserved");
  }

  const clash = await findOverlappingReservation(crane.id, input.startDate, input.endDate);
  if (clash) {
    throw AppError.conflict(
      `That crane already has an active reservation overlapping ${formatDate(clash.startDate)} – ${formatDate(clash.endDate)}`,
    );
  }

  let created;
  try {
    created = await prisma.reservation.create({
      data: {
        craneId: crane.id,
        startDate: input.startDate,
        endDate: input.endDate,
        type: ReservationType.BLOCKED,
        status: ReservationStatus.ACTIVE,
        createdById: actor.id,
      },
      select: RESERVATION_SELECT,
    });
  } catch (error) {
    // The constraint is the backstop: two admins can pass the check above at the
    // same instant, and the exclusion constraint lets exactly one of them win.
    if (error instanceof Error && error.message.includes("reservations_active_no_overlap")) {
      throw AppError.conflict("That crane was just reserved for an overlapping period");
    }
    throw error;
  }

  await recordAudit({
    entity: "reservation",
    entityId: created.id,
    action: "block",
    newValue: {
      craneId: created.craneId,
      startDate: created.startDate,
      endDate: created.endDate,
      type: created.type,
      status: created.status,
      reason: input.reason ?? null,
    },
    craneId: created.craneId,
    actor: auditActor(actor),
  });

  return toView(created);
}

export interface ReleaseResult {
  reservation: ReservationView;
  notified: number;
}

export async function releaseReservation(
  reservationId: string,
  raw: unknown,
  actor: ReservationActor,
): Promise<ReleaseResult> {
  assertAdmin(actor);
  const input: ReleaseReservationInput = releaseReservationSchema.parse(raw);

  const existing = await prisma.reservation.findUnique({
    where: { id: reservationId },
    select: RESERVATION_SELECT,
  });
  if (!existing) throw AppError.notFound("That reservation was not found");
  if (existing.status !== ReservationStatus.ACTIVE) {
    throw AppError.conflict(
      `This reservation is ${existing.status.toLowerCase()} and cannot be released`,
    );
  }

  const releasedAt = new Date();
  // A release frees the crane (decided 2026-12-14): a crane still Reserved goes
  // back to Available with its dates cleared, in the same transaction. A crane
  // the vendor has since moved to another status is left as they set it.
  const [updated, freed] = await prisma.$transaction(async (tx) => {
    const row = await tx.reservation.update({
      where: { id: reservationId },
      data: {
        status: ReservationStatus.RELEASED,
        releasedById: actor.id,
        releasedAt,
        releaseReason: input.reason,
      },
      select: RESERVATION_SELECT,
    });
    const crane = await tx.crane.updateMany({
      where: { id: row.craneId, currentStatus: CraneStatus.RESERVED },
      data: {
        currentStatus: CraneStatus.AVAILABLE,
        availableFrom: releasedAt,
        isDeployed: false,
        statusUpdatedAt: releasedAt,
        updatedBy: actor.id,
      },
    });
    return [row, crane.count > 0] as const;
  });

  await recordAudit({
    entity: "reservation",
    entityId: updated.id,
    action: "release",
    oldValue: { status: ReservationStatus.ACTIVE },
    newValue: {
      status: ReservationStatus.RELEASED,
      reason: input.reason,
      releasedAt: releasedAt.toISOString(),
      craneSetAvailable: freed,
    },
    craneId: updated.craneId,
    actor: auditActor(actor),
  });

  const notified = await notifyVendor(updated, actor, input.reason);

  return { reservation: toView(updated), notified };
}

/**
 * After a release the vendor must know their crane is free again — that is the
 * whole consequence of releasing it. Addresses come from the RFQ's recipients
 * when the reservation came from an award, and fall back to the vendor's own
 * recorded address, the same fail-per-address tolerance dispatch uses.
 */
async function notifyVendor(
  reservation: ReservationRow,
  actor: ReservationActor,
  reason: string,
): Promise<number> {
  const addresses = new Set<string>();
  if (reservation.rfqId) {
    const recipients = await prisma.rfqVendorRecipient.findMany({
      where: { rfqId: reservation.rfqId, vendorId: reservation.crane.vendorId },
      select: { emails: true },
    });
    for (const r of recipients) for (const address of r.emails) addresses.add(address);
  }
  if (reservation.crane.vendor.email) addresses.add(reservation.crane.vendor.email);
  if (addresses.size === 0) return 0;

  let notified = 0;
  for (const address of addresses) {
    await sendTemplate({
      to: address,
      template: "reservation_released",
      entity: "reservation",
      entityId: reservation.id,
      vars: {
        vendorName: reservation.crane.vendor.name ?? "The vendor",
        craneLabel: craneLabelOf(reservation.crane),
        periodText: reservation.startDate.getTime() === reservation.endDate.getTime()
          ? formatDate(reservation.startDate)
          : `${formatDate(reservation.startDate)} – ${formatDate(reservation.endDate)}`,
        releasedBy: actor.email,
        reasonBlock: optionalBlock(reason),
      },
    })
      .then((r) => {
        if (r.sent) notified += 1;
      })
      .catch((err) => console.error("[reservations] release email failed", err));
  }
  return notified;
}

/**
 * Reservations whose end date has passed stop being Active (brief 6.1). The
 * sweep runs on the scheduler and is idempotent: an already-Completed row is not
 * touched because the update filters on ACTIVE.
 */
export async function completeOverdueReservations(now = new Date()): Promise<number> {
  const today = toUtcMidnight(now);
  const result = await prisma.reservation.updateMany({
    where: { status: ReservationStatus.ACTIVE, endDate: { lt: today } },
    data: { status: ReservationStatus.COMPLETED },
  });
  return result.count;
}

/**
 * The active reservations for a set of cranes, for Reserved derivation in list
 * reads. Returns a map so callers do not repeat the query per crane.
 */
export type CraneReservations = Array<{
  type: ReservationType;
  status: ReservationStatus;
  startDate: Date;
  endDate: Date;
}>;

export async function activeReservationsByCrane(
  craneIds: string[],
): Promise<Map<string, CraneReservations>> {
  const map = new Map<string, CraneReservations>();
  if (craneIds.length === 0) return map;
  const rows = await prisma.reservation.findMany({
    where: { craneId: { in: craneIds }, status: ReservationStatus.ACTIVE },
    select: { craneId: true, type: true, status: true, startDate: true, endDate: true },
    orderBy: { startDate: "asc" },
  });
  for (const row of rows) {
    const list = map.get(row.craneId) ?? [];
    list.push(row);
    map.set(row.craneId, list);
  }
  return map;
}
