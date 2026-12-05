/**
 * The single definition of a crane status on the client.
 *
 * The server owns the stored enum. Everything the portal draws from it — the
 * words, the colours, the "busy or not" rule and the availability line — is
 * derived here so a list, a map legend and a form can never disagree.
 */
export const CRANE_STATUS_VALUES = [
  "AVAILABLE",
  "RESERVED",
  "UNDER_MAINTENANCE",
  "MOB",
  "DEMOB",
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

export const CRANE_STATUS_STYLE: Record<CraneStatus, CraneStatusStyle> = {
  AVAILABLE: {
    label: "Available",
    compactLabel: "Available",
    pillTone: "emerald",
    dotClass: "bg-emerald-500",
    fill: "#3ecf8e",
  },
  RESERVED: {
    label: "Reserved",
    compactLabel: "Reserved",
    pillTone: "blue",
    dotClass: "bg-blue-500",
    fill: "#f5a623",
  },
  UNDER_MAINTENANCE: {
    label: "Under maintenance",
    compactLabel: "Maintenance",
    pillTone: "amber",
    dotClass: "bg-amber-500",
    fill: "#8a8d94",
  },
  MOB: {
    label: "MOB",
    compactLabel: "MOB",
    pillTone: "neutral",
    dotClass: "bg-cyan-500",
    fill: "#5b8def",
  },
  DEMOB: {
    label: "DEMOB",
    compactLabel: "DEMOB",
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

/** Only RESERVED holds a crane for work. MOB and DEMOB are movement states. */
export const BUSY_STATUSES = ["RESERVED"] as const satisfies readonly CraneStatus[];
export const INFORMATIONAL_STATUSES = ["MOB", "DEMOB"] as const satisfies readonly CraneStatus[];
export const AVAILABLE_ONLY_STATUSES = ["AVAILABLE"] as const satisfies readonly CraneStatus[];
export const AVAILABLE_LIKE_STATUSES = [
  "AVAILABLE",
  ...INFORMATIONAL_STATUSES,
] as const satisfies readonly CraneStatus[];
export const BROWSE_AVAILABILITY_VALUES = [
  "AVAILABLE",
  "RESERVED",
  "UNDER_MAINTENANCE",
  "ALL",
] as const;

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
  return status === "UNDER_MAINTENANCE";
}

/** `availableFrom` is cleared for the free-now states, never for RESERVED. */
export function clearsAvailableFrom(status: string | null | undefined): boolean {
  return isAvailableLikeStatus(status);
}

export const CRANE_AVAILABILITY_LABELS = {
  freeNow: "Free now",
  inMaintenance: "In maintenance",
  reserved: "Reserved",
  unknown: "Availability unknown",
  readyPrefix: "Ready",
  freeFromPrefix: "Free from",
} as const;

/**
 * One-line availability for discovery cards. Date formatting stays with the
 * caller; the decision about which line to show lives only here.
 */
export function craneAvailabilityText(
  status: string | null | undefined,
  dates: { availableFrom?: string | null; expectedReadyDate?: string | null },
  formatDate: (iso: string | null) => string | null,
): string {
  if (!isKnownCraneStatus(status)) return CRANE_AVAILABILITY_LABELS.unknown;

  if (isAvailableLikeStatus(status)) {
    return isInformationalStatus(status)
      ? `${CRANE_AVAILABILITY_LABELS.freeNow} · ${craneStatusCompactLabel(status)}`
      : CRANE_AVAILABILITY_LABELS.freeNow;
  }

  if (isMaintenanceStatus(status)) {
    const ready = formatDate(dates.expectedReadyDate ?? null);
    return ready
      ? `${CRANE_AVAILABILITY_LABELS.readyPrefix} ${ready}`
      : CRANE_AVAILABILITY_LABELS.inMaintenance;
  }

  const from = formatDate(dates.availableFrom ?? null);
  return from
    ? `${CRANE_AVAILABILITY_LABELS.freeFromPrefix} ${from}`
    : CRANE_AVAILABILITY_LABELS.reserved;
}
