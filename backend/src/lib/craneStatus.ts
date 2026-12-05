import { CraneStatus } from "../generated/prisma/client";

/**
 * The single definition of a crane's working status on the server.
 *
 * Prisma owns the stored value; this file owns every rule and user-facing word
 * derived from it. Services import the arrays and helpers instead of repeating
 * "MOB or DEMOB is informational" checks in their own query builders.
 */
export const CRANE_STATUS_VALUES = [
  CraneStatus.AVAILABLE,
  CraneStatus.RESERVED,
  CraneStatus.UNDER_MAINTENANCE,
  CraneStatus.MOB,
  CraneStatus.DEMOB,
] as const;

export type VendorCraneStatus = (typeof CRANE_STATUS_VALUES)[number];

export const DEFAULT_CRANE_STATUS = CraneStatus.AVAILABLE;

/** Every crane status is vendor-selectable; a live booking also reads as Reserved. */
export const VENDOR_SELECTABLE_STATUSES = CRANE_STATUS_VALUES;

export const CRANE_STATUS_LABELS: Record<CraneStatus, string> = {
  [CraneStatus.AVAILABLE]: "Available",
  [CraneStatus.RESERVED]: "Reserved",
  [CraneStatus.UNDER_MAINTENANCE]: "Under maintenance",
  [CraneStatus.MOB]: "MOB",
  [CraneStatus.DEMOB]: "DEMOB",
};

const labels = CRANE_STATUS_VALUES.map((status) => CRANE_STATUS_LABELS[status]);
const lastLabel = labels[labels.length - 1];

/** Shared by form errors, bulk-upload errors and the spreadsheet guidance. */
export const CRANE_STATUS_CHOICE_SENTENCE = `${labels.slice(0, -1).join(", ")} or ${lastLabel}`;
export const CRANE_STATUS_SHEET_HELP = `Available (default), ${labels.slice(1, -1).join(", ")} or ${lastLabel}.`;

/**
 * Only RESERVED holds a crane for work. MOB and DEMOB are informational
 * movement states: they need no date and do not block an RFQ.
 */
export const BUSY_STATUSES = [CraneStatus.RESERVED] as const;
export const INFORMATIONAL_STATUSES = [CraneStatus.MOB, CraneStatus.DEMOB] as const;

/** Find cranes recommendations only ever offer a strictly AVAILABLE crane. */
export const AVAILABLE_ONLY_STATUSES = [CraneStatus.AVAILABLE] as const;

/** Statuses that assert the crane is free now and therefore clear `availableFrom`. */
export const AVAILABLE_LIKE_STATUSES = [
  CraneStatus.AVAILABLE,
  ...INFORMATIONAL_STATUSES,
] as const;

/** The browse filter deliberately excludes the informational movement states. */
export const BROWSE_AVAILABILITY_VALUES = [
  CraneStatus.AVAILABLE,
  CraneStatus.RESERVED,
  CraneStatus.UNDER_MAINTENANCE,
  "ALL",
] as const;

/** Accepted spreadsheet words, including the older Engaged spelling for RESERVED. */
export const CRANE_STATUS_IMPORT_ALIASES: ReadonlyMap<string, CraneStatus> = new Map([
  ["available", CraneStatus.AVAILABLE],
  ["reserved", CraneStatus.RESERVED],
  ["engaged", CraneStatus.RESERVED],
  ["mob", CraneStatus.MOB],
  ["mobilisation", CraneStatus.MOB],
  ["mobilization", CraneStatus.MOB],
  ["demob", CraneStatus.DEMOB],
  ["demobilisation", CraneStatus.DEMOB],
  ["demobilization", CraneStatus.DEMOB],
  ["undermaintenance", CraneStatus.UNDER_MAINTENANCE],
  ["maintenance", CraneStatus.UNDER_MAINTENANCE],
  ["underrepair", CraneStatus.UNDER_MAINTENANCE],
]);

function hasStatus(status: string | null | undefined, values: readonly string[]): boolean {
  return values.includes(status ?? "");
}

export function isBusyStatus(status: string | null | undefined): boolean {
  return hasStatus(status, BUSY_STATUSES);
}

export function isInformationalStatus(status: string | null | undefined): boolean {
  return hasStatus(status, INFORMATIONAL_STATUSES);
}

export function isAvailableStatus(status: string | null | undefined): boolean {
  return hasStatus(status, AVAILABLE_ONLY_STATUSES);
}

export function isAvailableLikeStatus(status: string | null | undefined): boolean {
  return hasStatus(status, AVAILABLE_LIKE_STATUSES);
}

export function isMaintenanceStatus(status: string | null | undefined): boolean {
  return status === CraneStatus.UNDER_MAINTENANCE;
}

/** `availableFrom` is cleared for the free-now states, never for RESERVED. */
export function clearsAvailableFrom(status: string | null | undefined): boolean {
  return isAvailableLikeStatus(status);
}
