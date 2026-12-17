import { CraneStatus } from "../generated/prisma/client";

/**
 * The single definition of a crane's working status on the server.
 *
 * Prisma owns the stored value; this file owns every rule and user-facing word
 * derived from it, so the form, the quote checks, the calendar and the
 * reminders cannot disagree about what a status means.
 *
 * The seven statuses (decided 2026-12-14):
 * - Available: free now.
 * - Not Available: out of service for a reason other than maintenance; may say
 *   when it is back (`availableFrom`, optional).
 * - Reserved: held for SML work, set by an award or by hand; needs
 *   `availableFrom`. The only status that may be marked Deployed.
 * - Under Maintenance: needs `availableFrom` (the date it is back in service).
 * - Mobilization in Progress / Demobilization in Progress: moving; no date, so
 *   their availability is unknown.
 * - On Rent: on rent for a project outside the portal; needs `availableFrom`.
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
  [CraneStatus.NOT_AVAILABLE]: "Not Available",
  [CraneStatus.RESERVED]: "Reserved",
  [CraneStatus.UNDER_MAINTENANCE]: "Under Maintenance",
  [CraneStatus.MOBILIZATION_IN_PROGRESS]: "Mobilization in Progress",
  [CraneStatus.ON_RENT]: "On Rent",
  [CraneStatus.DEMOBILIZATION_IN_PROGRESS]: "Demobilization in Progress",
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

/** Spreadsheet words: the seven labels only (case, spaces and punctuation ignored). */
export const CRANE_STATUS_IMPORT_ALIASES: ReadonlyMap<string, CraneStatus> = new Map(
  CRANE_STATUS_VALUES.map((status) => [CRANE_STATUS_LABELS[status].toLowerCase().replace(/[^a-z]/g, ""), status]),
);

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

/** Reserved, On Rent and Under Maintenance must carry `availableFrom`. */
export function needsAvailableFrom(status: string | null | undefined): boolean {
  return hasStatus(status, AVAILABLE_FROM_REQUIRED_STATUSES);
}

/** Reserved, On Rent, Under Maintenance and Not Available keep `availableFrom`; every other status clears it. */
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
 * - "date_passed": Reserved, On Rent, Under Maintenance or Not Available whose
 *   available-from date has passed.
 * - "moving_too_long": Mobilization or Demobilization for 30 days or more.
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
