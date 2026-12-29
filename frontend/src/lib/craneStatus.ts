/**
 * The single definition of a crane status on the client.
 *
 * The server owns the stored enum and the rules (backend/src/lib/craneStatus.ts).
 * Everything the portal draws from it — the words, the colours, which dates a
 * status carries and the availability line — is derived here so a list, a map
 * legend and a form can never disagree. Stored enum values are unchanged; the
 * displayed words use sentence case and UK spelling (Booked, Mobilising, On
 * hire, Demobilising, Under maintenance, Not available).
 */
export const CRANE_STATUS_VALUES = [
  "AVAILABLE",
  "NOT_AVAILABLE",
  "RESERVED",
  "UNDER_MAINTENANCE",
  "MOBILIZATION_IN_PROGRESS",
  "ON_RENT",
  "DEMOBILIZATION_IN_PROGRESS",
] as const;

export type CraneStatus = (typeof CRANE_STATUS_VALUES)[number];
export type CraneStatusTone = "neutral" | "blue" | "amber" | "emerald" | "red" | "muted";

export const DEFAULT_CRANE_STATUS: CraneStatus = "AVAILABLE";

interface CraneStatusStyle {
  label: string;
  compactLabel: string;
  pillTone: CraneStatusTone;
  dotClass: string;
  fill: string;
}

/**
 * Colours grouped by meaning: green is free, blue shades are committed
 * (Booked, On hire), cyan and violet are moving, amber and red are out of
 * service (Under maintenance, Not available).
 */
export const CRANE_STATUS_STYLE: Record<CraneStatus, CraneStatusStyle> = {
  AVAILABLE: {
    label: "Available",
    compactLabel: "Available",
    pillTone: "emerald",
    dotClass: "bg-emerald-500",
    fill: "#3ecf8e",
  },
  NOT_AVAILABLE: {
    label: "Not available",
    compactLabel: "Not available",
    pillTone: "red",
    dotClass: "bg-red-500",
    fill: "#ef4444",
  },
  RESERVED: {
    label: "Booked",
    compactLabel: "Booked",
    pillTone: "blue",
    dotClass: "bg-blue-500",
    fill: "#3b82f6",
  },
  UNDER_MAINTENANCE: {
    label: "Under maintenance",
    compactLabel: "Under maintenance",
    pillTone: "amber",
    dotClass: "bg-amber-500",
    fill: "#f59e0b",
  },
  MOBILIZATION_IN_PROGRESS: {
    label: "Mobilising",
    compactLabel: "Mobilising",
    pillTone: "neutral",
    dotClass: "bg-cyan-500",
    fill: "#06b6d4",
  },
  ON_RENT: {
    label: "On hire",
    compactLabel: "On hire",
    pillTone: "blue",
    dotClass: "bg-indigo-500",
    fill: "#6366f1",
  },
  DEMOBILIZATION_IN_PROGRESS: {
    label: "Demobilising",
    compactLabel: "Demobilising",
    pillTone: "muted",
    dotClass: "bg-violet-500",
    fill: "#a78bfa",
  },
};

function styleMap<K extends keyof CraneStatusStyle>(key: K): Record<CraneStatus, CraneStatusStyle[K]> {
  return Object.fromEntries(
    CRANE_STATUS_VALUES.map((status) => [status, CRANE_STATUS_STYLE[status][key]]),
  ) as Record<CraneStatus, CraneStatusStyle[K]>;
}

export const CRANE_STATUS_LABELS = styleMap("label");
export const CRANE_STATUS_COMPACT_LABELS = styleMap("compactLabel");
export const CRANE_STATUS_PILL_TONES = styleMap("pillTone");
export const CRANE_STATUS_DOT_CLASSES = styleMap("dotClass");
export const CRANE_STATUS_FILLS = styleMap("fill");

/**
 * An absent, retired or malformed status is shown as unknown. It is never
 * quietly treated as available, and no screen invents a meaning for the gap.
 */
export const UNKNOWN_CRANE_STATUS_LABEL = "Unknown status";
export const UNKNOWN_CRANE_STATUS_DOT_CLASS = "bg-slate-500";
export const UNKNOWN_CRANE_STATUS_FILL = "#8a8d94";

export function isKnownCraneStatus(status: string | null | undefined): status is CraneStatus {
  return typeof status === "string" && Object.prototype.hasOwnProperty.call(CRANE_STATUS_STYLE, status);
}

export function craneStatusLabel(status: string | null | undefined): string {
  return isKnownCraneStatus(status) ? CRANE_STATUS_LABELS[status] : UNKNOWN_CRANE_STATUS_LABEL;
}

export function craneStatusCompactLabel(status: string | null | undefined): string {
  return isKnownCraneStatus(status)
    ? CRANE_STATUS_COMPACT_LABELS[status]
    : UNKNOWN_CRANE_STATUS_LABEL;
}

export function craneStatusPillTone(status: string | null | undefined): CraneStatusTone {
  return isKnownCraneStatus(status) ? CRANE_STATUS_PILL_TONES[status] : "neutral";
}

export function craneStatusDot(status: string | null | undefined): string {
  return isKnownCraneStatus(status) ? CRANE_STATUS_DOT_CLASSES[status] : UNKNOWN_CRANE_STATUS_DOT_CLASS;
}

export function craneFill(status: string | null | undefined): string {
  return isKnownCraneStatus(status) ? CRANE_STATUS_FILLS[status] : UNKNOWN_CRANE_STATUS_FILL;
}

/**
 * Every status except AVAILABLE must say when the crane is free again.
 * AVAILABLE is auto-set to today by the server.
 */
export const AVAILABLE_FROM_REQUIRED_STATUSES = [
  "NOT_AVAILABLE",
  "RESERVED",
  "UNDER_MAINTENANCE",
  "MOBILIZATION_IN_PROGRESS",
  "ON_RENT",
  "DEMOBILIZATION_IN_PROGRESS",
] as const satisfies readonly CraneStatus[];
/** All statuses carry "Available from" (required or auto-set for AVAILABLE). */
export const AVAILABLE_FROM_STATUSES = [
  ...AVAILABLE_FROM_REQUIRED_STATUSES,
  "AVAILABLE",
] as const satisfies readonly CraneStatus[];
export const MOVEMENT_STATUSES = [
  "MOBILIZATION_IN_PROGRESS",
  "DEMOBILIZATION_IN_PROGRESS",
] as const satisfies readonly CraneStatus[];

/** The availability filter: one option per status, plus All. */
export const BROWSE_AVAILABILITY_VALUES = [...CRANE_STATUS_VALUES, "ALL"] as const;

function hasStatus(status: string | null | undefined, values: readonly string[]): boolean {
  return values.includes(status ?? "");
}

export function isAvailableStatus(status: string | null | undefined): boolean {
  return status === "AVAILABLE";
}

export function isReservedStatus(status: string | null | undefined): boolean {
  return status === "RESERVED";
}

export function isMaintenanceStatus(status: string | null | undefined): boolean {
  return status === "UNDER_MAINTENANCE";
}

export function isMovementStatus(status: string | null | undefined): boolean {
  return hasStatus(status, MOVEMENT_STATUSES);
}

export function needsAvailableFrom(status: string | null | undefined): boolean {
  return hasStatus(status, AVAILABLE_FROM_REQUIRED_STATUSES);
}

export function keepsAvailableFrom(status: string | null | undefined): boolean {
  return hasStatus(status, AVAILABLE_FROM_STATUSES);
}

export const CRANE_AVAILABILITY_LABELS = {
  freeNow: "Free now",
  freeFromPrefix: "Free from",
  onRentPrefix: "On hire · free from",
  availableFromPrefix: "Available from",
  notAvailable: "Not available",
  notAvailableUntilPrefix: "Not available until",
  unknown: "Availability unknown",
} as const;

/**
 * One-line availability for cards and profiles (decided 2026-12-14). Date
 * formatting stays with the caller; the decision about which line to show
 * lives only here.
 */
export function craneAvailabilityText(
  status: string | null | undefined,
  dates: { availableFrom?: string | null },
  formatDate: (iso: string | null) => string | null,
): string {
  if (!isKnownCraneStatus(status)) return CRANE_AVAILABILITY_LABELS.unknown;
  const from = formatDate(dates.availableFrom ?? null);
  switch (status) {
    case "AVAILABLE":
      return CRANE_AVAILABILITY_LABELS.freeNow;
    case "RESERVED":
      return from ? `${CRANE_AVAILABILITY_LABELS.freeFromPrefix} ${from}` : CRANE_STATUS_LABELS.RESERVED;
    case "ON_RENT":
      return from ? `${CRANE_AVAILABILITY_LABELS.onRentPrefix} ${from}` : CRANE_STATUS_LABELS.ON_RENT;
    case "NOT_AVAILABLE":
      return from
        ? `${CRANE_AVAILABILITY_LABELS.notAvailableUntilPrefix} ${from}`
        : CRANE_AVAILABILITY_LABELS.notAvailable;
    case "UNDER_MAINTENANCE":
      return from ? `${CRANE_AVAILABILITY_LABELS.availableFromPrefix} ${from}` : CRANE_STATUS_LABELS.UNDER_MAINTENANCE;
    default:
      // Mobilising / Demobilising: the status name only.
      return CRANE_STATUS_LABELS[status];
  }
}

/** Days in a moving status before the vendor is asked to update it. */
export const MOVEMENT_REMINDER_DAYS = 30;

/**
 * Why a crane's status needs confirming, or null — the same rule as the server
 * (backend/src/lib/craneStatus.ts `statusReminder`): a dated status past its
 * date, or Mobilising/Demobilising for 30 days or more.
 */
export function statusReminder(
  crane: {
    currentStatus: string;
    availableFrom: string | null;
    statusUpdatedAt: string;
  },
  todayKey: string,
): "date_passed" | "moving_too_long" | null {
  if (keepsAvailableFrom(crane.currentStatus) && crane.availableFrom && crane.availableFrom.slice(0, 10) < todayKey) {
    return "date_passed";
  }
  if (isMovementStatus(crane.currentStatus)) {
    const days = (Date.parse(`${todayKey}T00:00:00Z`) - Date.parse(crane.statusUpdatedAt)) / 86_400_000;
    if (days >= MOVEMENT_REMINDER_DAYS) return "moving_too_long";
  }
  return null;
}
