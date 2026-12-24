import { CraneStatus } from "../generated/prisma/client";

/**
 * The single definition of a crane's working status on the server.
 *
 * Prisma owns the stored value; this file owns every rule and user-facing word
 * derived from it, so the form, the quote checks, the calendar and the
 * reminders cannot disagree about what a status means.
 *
 * Stored enum values are decided by Prisma; displayed words use sentence case
 * and UK spelling:
 * - Available: free now.
 * - Not available: out of service for a reason other than maintenance; may say
 *   when it is back (`availableFrom`, optional).
 * - Booked: held for SML work, set by an award or by hand; needs
 *   `availableFrom`. The only status that may be marked Deployed.
 * - Under maintenance: needs `availableFrom` (the date it is back in service).
 * - Mobilising / Demobilising: moving; no date, so their availability is unknown.
 * - On hire: on rent for a project outside the portal; needs `availableFrom`.
 */
export const CRANE_STATUS_VALUES = [
  CraneStatus.AVAILABLE,
  CraneStatus.NOT_AVAILABLE,
  CraneStatus.RESERVED,
  CraneStatus.UNDER_MAINTENANCE,
  CraneStatus.MOBILIZATION_IN_PROGRESS,
  CraneStatus.ON_RENT,
  CraneStatus.DEMOBILIZATION_IN_PROGRESS,
] as const;

export type VendorCraneStatus = (typeof CRANE_STATUS_VALUES)[number];

export const DEFAULT_CRANE_STATUS = CraneStatus.AVAILABLE;

/** Every status can be chosen by the vendor (and by SML on their behalf). */
export const VENDOR_SELECTABLE_STATUSES = CRANE_STATUS_VALUES;

export const CRANE_STATUS_LABELS: Record<CraneStatus, string> = {
  [CraneStatus.AVAILABLE]: "Available",
  [CraneStatus.NOT_AVAILABLE]: "Not available",
  [CraneStatus.RESERVED]: "Booked",
  [CraneStatus.UNDER_MAINTENANCE]: "Under maintenance",
  [CraneStatus.MOBILIZATION_IN_PROGRESS]: "Mobilising",
  [CraneStatus.ON_RENT]: "On hire",
  [CraneStatus.DEMOBILIZATION_IN_PROGRESS]: "Demobilising",
};

const labels = CRANE_STATUS_VALUES.map((status) => CRANE_STATUS_LABELS[status]);
const lastLabel = labels[labels.length - 1];

/** Shared by form errors, bulk-upload errors and the spreadsheet guidance. */
export const CRANE_STATUS_CHOICE_SENTENCE = `${labels.slice(0, -1).join(", ")} or ${lastLabel}`;
export const CRANE_STATUS_SHEET_HELP = `Available (default), ${labels.slice(1, -1).join(", ")} or ${lastLabel}.`;

/** Statuses that must say when the crane is free again (`availableFrom`). */
export const AVAILABLE_FROM_REQUIRED_STATUSES = [
  CraneStatus.RESERVED,
  CraneStatus.ON_RENT,
  CraneStatus.UNDER_MAINTENANCE,
] as const;
/** Statuses that may carry `availableFrom` (required or optional). */
export const AVAILABLE_FROM_STATUSES = [...AVAILABLE_FROM_REQUIRED_STATUSES, CraneStatus.NOT_AVAILABLE] as const;
/** Moving states: no date, availability unknown; reminded after 30 days. */
export const MOVEMENT_STATUSES = [
  CraneStatus.MOBILIZATION_IN_PROGRESS,
  CraneStatus.DEMOBILIZATION_IN_PROGRESS,
] as const;
/** Days in a movement status before the vendor is asked to update it. */
export const MOVEMENT_REMINDER_DAYS = 30;

/** Find cranes recommendations only ever offer a strictly AVAILABLE crane. */
export const AVAILABLE_ONLY_STATUSES = [CraneStatus.AVAILABLE] as const;

/** The availability filter: one option per status, plus All. */
export const BROWSE_AVAILABILITY_VALUES = [...CRANE_STATUS_VALUES, "ALL"] as const;

/**
 * Spreadsheet words: the displayed labels plus the older words vendors already
 * have in their templates (case, spaces and punctuation ignored). Renaming the
 * labels must not make an old upload fail.
 */
export const CRANE_STATUS_IMPORT_ALIASES: ReadonlyMap<string, CraneStatus> = new Map([
  ...CRANE_STATUS_VALUES.map(
    (status) =>
      [CRANE_STATUS_LABELS[status].toLowerCase().replace(/[^a-z]/g, ""), status] as [string, CraneStatus],
  ),
  ["reserved", CraneStatus.RESERVED],
  ["engaged", CraneStatus.RESERVED],
  ["onrent", CraneStatus.ON_RENT],
  ["mobilizationinprogress", CraneStatus.MOBILIZATION_IN_PROGRESS],
  ["mobilizing", CraneStatus.MOBILIZATION_IN_PROGRESS],
  ["mob", CraneStatus.MOBILIZATION_IN_PROGRESS],
  ["demobilizationinprogress", CraneStatus.DEMOBILIZATION_IN_PROGRESS],
  ["demobilization", CraneStatus.DEMOBILIZATION_IN_PROGRESS],
  ["demobilisationinprogress", CraneStatus.DEMOBILIZATION_IN_PROGRESS],
  ["demobilisation", CraneStatus.DEMOBILIZATION_IN_PROGRESS],
  ["demobilizing", CraneStatus.DEMOBILIZATION_IN_PROGRESS],
  ["demob", CraneStatus.DEMOBILIZATION_IN_PROGRESS],
  ["maintenance", CraneStatus.UNDER_MAINTENANCE],
  ["underrepair", CraneStatus.UNDER_MAINTENANCE],
]);

function hasStatus(status: string | null | undefined, values: readonly string[]): boolean {
  return values.includes(status ?? "");
}

export function isAvailableStatus(status: string | null | undefined): boolean {
  return status === CraneStatus.AVAILABLE;
}

export function isReservedStatus(status: string | null | undefined): boolean {
  return status === CraneStatus.RESERVED;
}

export function isMaintenanceStatus(status: string | null | undefined): boolean {
  return status === CraneStatus.UNDER_MAINTENANCE;
}

export function isMovementStatus(status: string | null | undefined): boolean {
  return hasStatus(status, MOVEMENT_STATUSES);
}

/** Booked, On hire and Under maintenance must carry `availableFrom`. */
export function needsAvailableFrom(status: string | null | undefined): boolean {
  return hasStatus(status, AVAILABLE_FROM_REQUIRED_STATUSES);
}

/** Booked, On hire, Under maintenance and Not available keep `availableFrom`; every other status clears it. */
export function keepsAvailableFrom(status: string | null | undefined): boolean {
  return hasStatus(status, AVAILABLE_FROM_STATUSES);
}

/** When a crane is free again, as far as its own status says. */
export type CraneFreeFrom = { kind: "now" } | { kind: "date"; date: Date } | { kind: "unknown" };

export function craneFreeFrom(crane: {
  currentStatus: string;
  availableFrom: Date | null;
}): CraneFreeFrom {
  if (isAvailableStatus(crane.currentStatus)) return { kind: "now" };
  if (keepsAvailableFrom(crane.currentStatus)) {
    return crane.availableFrom ? { kind: "date", date: crane.availableFrom } : { kind: "unknown" };
  }
  return { kind: "unknown" };
}

const dayOf = (date: Date) => date.toISOString().slice(0, 10);

/** True when the crane's own status says it is free on or before `start` (compared by day). */
export function isFreeBy(
  crane: { currentStatus: string; availableFrom: Date | null },
  start: Date,
): boolean {
  const free = craneFreeFrom(crane);
  if (free.kind === "now") return true;
  if (free.kind === "unknown") return false;
  return dayOf(free.date) <= dayOf(start);
}

/**
 * Why a crane's status needs confirming, or null (decided 2026-12-14):
 * - "date_passed": Booked, On hire, Under maintenance or Not available whose
 *   available-from date has passed.
 * - "moving_too_long": Mobilising or Demobilising for 30 days or more.
 * Shown on the vendor dashboard and counted on SML's admin overview.
 */
export type StatusReminder = "date_passed" | "moving_too_long";

export function statusReminder(
  crane: {
    currentStatus: string;
    availableFrom: Date | null;
    statusUpdatedAt: Date;
  },
  now: Date,
): StatusReminder | null {
  const today = dayOf(now);
  if (keepsAvailableFrom(crane.currentStatus) && crane.availableFrom && dayOf(crane.availableFrom) < today) {
    return "date_passed";
  }
  if (
    isMovementStatus(crane.currentStatus) &&
    now.getTime() - crane.statusUpdatedAt.getTime() >= MOVEMENT_REMINDER_DAYS * 24 * 60 * 60 * 1000
  ) {
    return "moving_too_long";
  }
  return null;
}

/** The same test as `statusReminder`, as a database filter (for counts and lists). */
export function statusReminderWhere(now: Date) {
  const todayStart = new Date(`${dayOf(now)}T00:00:00.000Z`);
  const movedBefore = new Date(now.getTime() - MOVEMENT_REMINDER_DAYS * 24 * 60 * 60 * 1000);
  return {
    OR: [
      { currentStatus: { in: [...AVAILABLE_FROM_STATUSES] }, availableFrom: { lt: todayStart } },
      { currentStatus: { in: [...MOVEMENT_STATUSES] }, statusUpdatedAt: { lte: movedBefore } },
    ],
  };
}
