const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

const IST = "Asia/Kolkata";

/**
 * One display vocabulary for portal-generated text: `DD-MMM-YYYY` for dates,
 * `DD-MMM-YYYY HH:mm IST` for instants, `300 T` for capacity and `₹5,50,000`
 * for money. `Intl` parts are used only to read numeric fields; the month name
 * comes from a fixed list so a server locale can never spell "Sep" as "Sept".
 */
function dateParts(value: Date | string, timeZone: string): Record<string, string> {
  const date = value instanceof Date ? value : new Date(value);
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  return Object.fromEntries(parts.map((part) => [part.type, part.value]));
}

export function formatDate(value: Date | string, timeZone = "UTC"): string {
  const parts = dateParts(value, timeZone);
  const month = MONTHS[Number(parts.month) - 1] ?? "Jan";
  return `${parts.day}-${month}-${parts.year}`;
}

/** Stored instants are always read in India time, whatever the server's zone. */
export function formatDateTime(value: Date | string): string {
  const parts = dateParts(value, IST);
  const month = MONTHS[Number(parts.month) - 1] ?? "Jan";
  return `${parts.day}-${month}-${parts.year} ${parts.hour}:${parts.minute} IST`;
}

/**
 * "Crawler crane" — the same sentence-case type label the portal shows.
 * Reference data stores "Crawler Crane"; older records may hold a code.
 */
export function formatCraneTypeLabel(name: string | null | undefined): string {
  const words = (name ?? "crane")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
  if (!words) return "Crane";
  const withNoun = /\bcrane\b/.test(words) ? words : `${words} crane`;
  return withNoun.charAt(0).toUpperCase() + withNoun.slice(1);
}

/**
 * Resolves a crane type typed into an uploaded sheet to its stored code.
 *
 * The downloadable templates put `formatCraneTypeLabel(name)` on their Lists
 * sheet ("Tmc crane", "Telehandler crane"), while older sheets and the form use
 * the raw code or name ("TMC", "Telehandler"). Accept all three so a value
 * picked straight from the dropdown never fails validation.
 */
export function resolveCraneTypeLabel(
  raw: string | undefined,
  entries: Array<{ code: string; name: string }>,
): string | null {
  const normalise = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, "");
  const wanted = normalise((raw ?? "").trim());
  if (!wanted) return null;
  return (
    entries.find(
      (entry) =>
        normalise(entry.code) === wanted ||
        normalise(entry.name) === wanted ||
        normalise(formatCraneTypeLabel(entry.name)) === wanted,
    )?.code ?? null
  );
}

/** "Item 1" — the short label used by alerts and upload results. */
export function formatItemLabel(itemNo: number | string | null | undefined): string {
  return itemNo === null || itemNo === undefined || itemNo === "" ? "Item" : `Item ${itemNo}`;
}

/** "CR-2026-0002 · Item 1" — the one reference for a line in generated text. */
export function formatItemReference(
  enquiryNo: string | null | undefined,
  itemNo: number | string | null | undefined,
): string {
  const reference = (enquiryNo ?? "").trim();
  const hasItem = itemNo !== null && itemNo !== undefined && itemNo !== "";
  return hasItem ? `${reference} · ${formatItemLabel(itemNo)}` : reference;
}

/** "300 T" — the same capacity label the portal shows. */
export function formatCapacityT(value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  const numeric = typeof value === "number" ? value : Number(String(value));
  if (!Number.isFinite(numeric)) return "—";
  const amount = Number.isInteger(numeric)
    ? String(numeric)
    : numeric.toFixed(1).replace(/\.0$/, "");
  return `${amount} T`;
}

/** "Min. 300 T" — a lower bound, not an exact crane size. */
export function formatMinCapacityT(value: unknown): string {
  const capacity = formatCapacityT(value);
  return capacity === "—" ? capacity : `Min. ${capacity}`;
}

/** Indian digit grouping, with paise only when the value actually has them. */
export function formatInr(value: number, fractionDigits = 0): string {
  if (!Number.isFinite(value)) return "—";
  const digits = value % 1 === 0 ? 0 : fractionDigits;
  return `₹${value.toLocaleString("en-IN", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })}`;
}

/** An email amount in Indian grouping, "₹90,000" or "₹13,333.33". */
export function emailAmount(value: number): string {
  return formatInr(value, 2);
}

/** "12 km", "Under 1 km", or "12 km (approximate)" for a straight-line or city-level estimate. */
export function emailDistance(km: number, approximate: boolean): string {
  const text = km < 1 ? "Under 1 km" : `${Math.round(km).toLocaleString("en-IN")} km`;
  return approximate ? `${text} (approximate)` : text;
}
