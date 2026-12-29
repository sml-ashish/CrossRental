import { CRANE_STATUS_LABELS } from "../lib/craneStatus";

/** Portal wording for a crane status instead of the raw database enum. */
export function craneStatusLabel(status: string | null | undefined): string {
  const key = String(status ?? "");
  return CRANE_STATUS_LABELS[key as keyof typeof CRANE_STATUS_LABELS] ?? key;
}

/** "Pune, MH" — city/area plus optional state code, without trailing commas. */
export function craneLocationLabel(
  currentLocation?: string | null,
  stateCode?: string | null,
): string {
  const city = String(currentLocation ?? "").trim();
  const state = String(stateCode ?? "").trim().toUpperCase();
  return [city, state].filter(Boolean).join(", ");
}

export interface FormattableCrane {
  craneCode?: string | null;
  make: string;
  model: string;
  capacityT: unknown;
  currentStatus: string;
  currentLocation?: string | null;
  stateCode?: string | null;
  loadChartFileRef?: string | null;
  loadChartFileName?: string | null;
}

function capacityLabel(capacityT: unknown): string {
  const value = Number(capacityT);
  return Number.isFinite(value) ? `${value}T` : "";
}

export function hasLoadChart(crane: Pick<FormattableCrane, "loadChartFileRef" | "loadChartFileName">): boolean {
  return Boolean(crane.loadChartFileRef || crane.loadChartFileName);
}

/**
 * "My cranes" list row: make model, capacity, portal status label, location.
 * Title fits WhatsApp's 24-char list-row limit; description fits 72 chars.
 */
export function formatMyCraneRow(crane: FormattableCrane, index: number): {
  title: string;
  description: string;
  textLine: string;
} {
  const name = `${crane.make} ${crane.model}`.trim();
  const capacity = capacityLabel(crane.capacityT);
  const status = craneStatusLabel(crane.currentStatus);
  const location = craneLocationLabel(crane.currentLocation, crane.stateCode);
  const description = [capacity, status, location].filter(Boolean).join(" · ");
  return {
    title: name.slice(0, 24),
    description: description.slice(0, 72),
    textLine: `${index}. ${[name, capacity, status, location].filter(Boolean).join(" · ")}`,
  };
}

/**
 * Quote picker row (Flow dropdown and chat list): crane code with ★ for tagged
 * cranes, and make/model + capacity + friendly status + "Chart missing" flag.
 */
export function formatQuoteCraneRow(
  crane: FormattableCrane,
  opts: { tagged?: boolean; maxTitle?: number; maxDescription?: number } = {},
): { title: string; description: string } {
  const maxTitle = opts.maxTitle ?? 24;
  const maxDescription = opts.maxDescription ?? 72;
  const base = String(crane.craneCode ?? `${crane.make} ${crane.model}`).trim();
  const title = `${opts.tagged ? "★ " : ""}${base}`.slice(0, maxTitle);
  const description = [
    `${crane.make} ${crane.model}`.trim(),
    capacityLabel(crane.capacityT),
    craneStatusLabel(crane.currentStatus),
    ...(hasLoadChart(crane) ? [] : ["Chart missing"]),
  ]
    .filter(Boolean)
    .join(" · ");
  return {
    title,
    description: description.slice(0, maxDescription),
  };
}
