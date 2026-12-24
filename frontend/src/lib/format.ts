/**
 * Display-only text helpers.
 *
 * These never touch stored data. The CR team types site names by hand — one
 * enquiry says "pune testing" — and a list that prints that next to "Pune,
 * Maharashtra" looks like two different places. Re-casing at render time fixes
 * the list without a migration rewriting what someone actually typed.
 *
 * Dates have one reading order everywhere: DD-MMM-YYYY, or DD-MMM where a
 * table cell has no room for the year. Instants are converted to India time
 * before those parts are taken; date-only values (stored at UTC midnight) keep
 * the day they name. Months come from a fixed list so a browser's locale never
 * turns "Sep" into "Sept" or reorders the parts. Capacities read `300 T`;
 * rupees read `₹5,50,000` in tables and `₹5.5 L` only on chart axes.
 */

/** The one display zone for every stored instant. */
export const IST_TIME_ZONE = "Asia/Kolkata";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

/** India is fixed at UTC+05:30, so no date library is needed to shift it. */
const IST_OFFSET_MS = 5 * 60 * 60 * 1000 + 30 * 60 * 1000;

interface DateParts {
  day: string;
  month: string;
  year: string;
  hour: string;
  minute: string;
  weekday: string;
}

function dateParts(value: string | number | Date | null | undefined): DateParts | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const ist = new Date(date.getTime() + IST_OFFSET_MS);
  return {
    day: String(ist.getUTCDate()).padStart(2, "0"),
    month: MONTHS[ist.getUTCMonth()] ?? "Jan",
    year: String(ist.getUTCFullYear()),
    hour: String(ist.getUTCHours()).padStart(2, "0"),
    minute: String(ist.getUTCMinutes()).padStart(2, "0"),
    weekday: WEEKDAYS[ist.getUTCDay()] ?? "",
  };
}

/** "pune testing" → "Pune Testing". Leaves stored values untouched. */
export function titleCase(value: string): string {
  return value.replace(/[A-Za-z][A-Za-z'’-]*/g, (word) => {
    return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
  });
}

/** The city part of a free-typed site location, re-cased for display. */
export function cityOf(row: { siteLocation: string }): string {
  return titleCase(row.siteLocation.split(",")[0]?.trim() || row.siteLocation);
}

/**
 * "Jamnagar, Gujarat" — the site as one line.
 *
 * The location is typed by hand and often already ends with the state, so the
 * state is only appended when it is not already there. Printing it twice makes
 * a single site read like two.
 */
export function siteLabel(row: {
  siteLocation: string;
  siteState?: { name: string } | null;
  siteStateCode?: string;
}): string {
  const location = titleCase(row.siteLocation.trim());
  const state = row.siteState?.name ? titleCase(row.siteState.name) : row.siteStateCode ?? "";
  if (state === "") return location;
  return location.toLowerCase().includes(state.toLowerCase()) ? location : `${location}, ${state}`;
}

/**
 * The crane type's display name. The current taxonomy (TMC, CC, Telehandler,
 * Forklift, Hydra, Farana, Palfinger, JCB) is already display-ready, so the
 * stored name is returned as-is — codes from older records are read as words.
 */
export function craneTypeLabel(name: string | null | undefined): string {
  const words = (name ?? "")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!words) return "Crane";
  return words;
}

/**
 * "Make Model" — one vocabulary for fleet lists, profiles and pickers.
 * When the model already starts with the make ("TEST QA 350" for make "TEST"),
 * the make is not repeated, so the name never reads "TEST TEST QA 350".
 */
export function craneMakeModel(
  make: string | null | undefined,
  model: string | null | undefined,
): string {
  const m = (make ?? "").trim();
  const mod = (model ?? "").trim();
  if (!m) return mod;
  if (!mod) return m;
  return mod.toLowerCase().startsWith(m.toLowerCase()) ? mod : `${m} ${mod}`;
}

/** "Item 1" — the one short label for an enquiry line across tabs and lists. */
export function formatItemLabel(itemNo: number | string | null | undefined): string {
  return itemNo === null || itemNo === undefined || itemNo === "" ? "Item" : `Item ${itemNo}`;
}

/** "CR-2026-0002 · Item 1" — the one reference for a line on every screen. */
export function formatItemReference(
  enquiryNo: string | null | undefined,
  itemNo: number | string | null | undefined,
): string {
  const reference = (enquiryNo ?? "").trim();
  const hasItem = itemNo !== null && itemNo !== undefined && itemNo !== "";
  return hasItem ? `${reference} · ${formatItemLabel(itemNo)}` : reference;
}

/** The word only, so callers keep control of number grouping. */
export function pluralWord(count: number, singular: string, plural = `${singular}s`): string {
  return count === 1 ? singular : plural;
}

/** Age wording shared by every "last confirmed" display: today / yesterday / N days ago. */
export function agoLabel(days: number): string {
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  return `${days} days ago`;
}

/**
 * The single "last confirmed" timestamp for a crane, as
 * "Last confirmed <date> · <age>". Date and age both come from `confirmedAt`,
 * so they can never contradict each other or differ from the other screens.
 */
export function lastConfirmedLabel(opts: {
  confirmedAt: string;
  daysSinceUpdate: number;
  stale?: boolean;
}): string {
  const date = new Date(opts.confirmedAt);
  if (Number.isNaN(date.getTime())) return "Last confirmed unknown";
  return `Last confirmed ${formatDate(date)} · ${agoLabel(opts.daysSinceUpdate)}${opts.stale ? " · stale" : ""}`;
}

/** "<date> · <age> ago" for label+value layouts (e.g. the crane profile fact). */
export function lastConfirmedDateAge(confirmedAt: string, daysSinceUpdate: number): string {
  const date = new Date(confirmedAt);
  if (Number.isNaN(date.getTime())) return "unknown";
  return `${formatDate(date)} · ${agoLabel(daysSinceUpdate)}`;
}

/** "300 T" — the one capacity vocabulary for filters, cards, RFQs and emails. */
export function formatCapacityT(value: number | string | null | undefined): string {
  if (value === null || value === undefined || value === "") return "—";
  const numeric = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(numeric)) return "—";
  const amount = Number.isInteger(numeric)
    ? String(numeric)
    : numeric.toFixed(1).replace(/\.0$/, "");
  return `${amount} T`;
}

/**
 * The one below-capacity label, everywhere a crane is shown against a
 * requirement: "Below capacity (−50 T)", naming the gap. Falls back to the
 * plain words when no required tonnage is known.
 */
export function belowCapacityLabel(
  requiredT: number | null | undefined,
  craneT: number,
): string {
  if (requiredT === null || requiredT === undefined || !Number.isFinite(requiredT)) {
    return "Below capacity";
  }
  const short = requiredT - craneT;
  if (short <= 0) return "Below capacity";
  return `Below capacity (−${formatCapacityT(short)})`;
}

/** "Min. 300 T" — a lower bound from a buyer, not an exact crane size. */
export function formatMinCapacityT(value: number | string | null | undefined): string {
  const capacity = formatCapacityT(value);
  return capacity === "—" ? capacity : `Min. ${capacity}`;
}

/** "₹5,50,000" — Indian grouping, no space after the mark, whole rupees by default. */
export function formatInr(value: number | null | undefined, fractionDigits = 0): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return `₹${value.toLocaleString("en-IN", {
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
  })}`;
}

/** "₹5.5 L" — chart axes only, and only beside a unit legend. */
export function formatCompactInr(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  const short = (amount: number, digits: number) =>
    Number(amount.toFixed(digits)).toString();
  const abs = Math.abs(value);
  if (abs >= 1_00_00_000) return `₹${short(value / 1_00_00_000, 2)} Cr`;
  if (abs >= 1_00_000) return `₹${short(value / 1_00_000, 1)} L`;
  if (abs >= 1_000) return `₹${short(value / 1_000, 1)} K`;
  return formatInr(value);
}

/** "09-Dec-2026" — the shared full-date display. */
export function formatDate(value: string | number | Date | null | undefined): string {
  const parts = dateParts(value);
  return parts ? `${parts.day}-${parts.month}-${parts.year}` : "—";
}

/** "09-Dec" — the compact form for table cells and tight labels. */
export function formatDateShort(value: string | number | Date | null | undefined): string {
  const parts = dateParts(value);
  return parts ? `${parts.day}-${parts.month}` : "—";
}

/** "Tue 09-Dec-2026" — for accessible labels and calendar ranges. */
export function formatDateWeekday(value: string | number | Date | null | undefined): string {
  const parts = dateParts(value);
  return parts ? `${parts.weekday} ${parts.day}-${parts.month}-${parts.year}` : "—";
}

/** "09-Dec-2026 – 20-Dec-2026" — one span, one vocabulary. */
export function formatDateRange(
  from: string | number | Date | null | undefined,
  to: string | number | Date | null | undefined,
): string {
  return `${formatDate(from)} – ${formatDate(to)}`;
}

/** "21-Dec-2026 00:50" — the shared instant display, always in India time. */
export function formatDateTime(value: string | number | Date | null | undefined): string {
  const parts = dateParts(value);
  return parts ? `${parts.day}-${parts.month}-${parts.year} ${parts.hour}:${parts.minute}` : "—";
}

/**
 * Calendar dates (required start, available from) use the same display as any
 * other date. Stored at UTC midnight, they still print the day they name.
 */
export const formatCalendarDate = formatDate;

/** Kept for the RFQ header and vendor history call sites. */
export const formatIstDate = formatDate;
export const formatIstDayMonth = formatDateShort;

function toIsoDay(year: number, month: number, day: number): string | null {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/**
 * Turn what someone typed in a date field into the `YYYY-MM-DD` the API wants.
 * The shared display form is accepted first; ISO (what the hidden native
 * pickers used to emit) and the common numeric form are accepted so a pasted
 * date or an old bookmark still works. Invalid input returns null and the field
 * keeps its previous value.
 */
export function parseDateInput(value: string): string | null {
  const text = value.trim();
  if (!text) return null;

  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (iso) return toIsoDay(Number(iso[1]), Number(iso[2]), Number(iso[3]));

  const named = /^(\d{1,2})-([A-Za-z]{3})(?:-(\d{4}))?$/.exec(text);
  if (named) {
    const month = MONTHS.findIndex((name) => name.toLowerCase() === named[2]?.toLowerCase());
    if (month < 0) return null;
    const year = named[3] ? Number(named[3]) : new Date().getFullYear();
    return toIsoDay(year, month + 1, Number(named[1]));
  }

  const numeric = /^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})$/.exec(text);
  if (numeric) return toIsoDay(Number(numeric[3]), Number(numeric[2]), Number(numeric[1]));

  return null;
}
