import { formatDateShort } from "./format";
import { RFQ_STATUS_LABELS, type DurationUnit, type RfqStatus } from "./rfqs";
import type { StatusPillTone } from "@/components/ui/status-pill";

/**
 * The words and tones the RFQ surfaces share.
 *
 * `statusTone` and `statusDisplay` are re-exported from the tracking page because
 * the detail screen already imports them from there; everything here is plain
 * display logic so the page and the preview drawer cannot drift apart.
 */

/**
 * The one sentence explaining an RFQ cancellation. Cancelling an RFQ ends that
 * RFQ and its threads only; the linked enquiry line is left alone.
 */
export const RFQ_CANCEL_NOTICE =
  "Cancelling tells every recipient. This is recorded and cannot be undone.";

/** The reason list for cancelling an RFQ; a note can be added to any of them. */
export const RFQ_CANCEL_REASONS = [
  "Customer cancelled",
  "Found own crane",
  "Rates too high",
  "Other",
] as const;

/** A status is a dot and a word. Draft is deliberately neutral, never amber. */
export function statusTone(status: RfqStatus): { dot: string; text: string } {
  switch (status) {
    case "AWARDED":
      return { dot: "bg-emerald-500", text: "text-emerald-600" };
    case "CANCELLED":
      // Muted grey-red: cancelled is an outcome, not an alarm.
      return { dot: "bg-red-700/70", text: "text-red-600/80" };
    case "EXPIRED":
      // Muted grey: the start date passed, so the RFQ is dead.
      return { dot: "bg-slate-400", text: "text-slate-500" };
    case "DRAFT":
      return { dot: "bg-slate-500", text: "text-slate-600" };
    default:
      return { dot: "bg-blue-500", text: "text-blue-600" };
  }
}

/**
 * The status column's word, shared with the status filter.
 *
 * A row's pill names the stored RFQ status, so filtering by "Open", "Awarded"
 * or "Draft" always lands on rows that say the same thing.
 */
export function statusDisplay(status: RfqStatus): { label: string; dot: string; text: string } {
  return { label: RFQ_STATUS_LABELS[status], ...statusTone(status) };
}

/** One pill tone per RFQ status, on every screen that shows one (SML and vendor). */
export function rfqStatusPillTone(status: RfqStatus): StatusPillTone {
  switch (status) {
    case "DRAFT":
      return "neutral";
    case "AWARDED":
      return "emerald";
    case "CANCELLED":
    case "EXPIRED":
      return "muted";
    default:
      return "blue";
  }
}

function plural(value: number, word: string): string {
  return `${value} ${word}${value === 1 ? "" : "s"}`;
}

/** "02-Dec" — the compact date used on RFQ status lines. */
export function formatStartShort(iso: string | null): string {
  return formatDateShort(iso);
}

export function durationLabel(value: number, unit: DurationUnit): string {
  const word = unit === "MONTHS" ? "month" : "day";
  return plural(value, word);
}

/** Whole days between the stored calendar date and today's local day. */
function startDayOffset(iso: string, now: number): number {
  const target = new Date(iso);
  if (Number.isNaN(target.getTime())) return 0;
  const targetDay = Date.UTC(
    target.getUTCFullYear(),
    target.getUTCMonth(),
    target.getUTCDate(),
  );
  const today = new Date(now);
  const todayDay = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  return Math.round((targetDay - todayDay) / 86_400_000);
}

/**
 * The start line under the RFQ status.
 *
 * A date that has already passed is said out loud: it usually means the lift is
 * wanted now and nobody has booked it, which is exactly the sort of thing a
 * tracking list should not hide.
 */
export function startNote(
  requiredStartDate: string,
  startDateTbc: boolean,
  durationValue: number,
  durationUnit: DurationUnit,
  now = Date.now(),
): { label: string; tone: "neutral" | "warn" } {
  if (startDateTbc) return { label: "Start TBC", tone: "warn" };

  const offset = startDayOffset(requiredStartDate, now);
  if (offset === 0) {
    return {
      label: `Starts today · ${durationLabel(durationValue, durationUnit)}`,
      tone: "neutral",
    };
  }
  if (offset < 0) {
    return {
      label: `Start passed ${plural(Math.abs(offset), "day")} ago`,
      tone: "warn",
    };
  }
  return {
    label: `Starts ${formatStartShort(requiredStartDate)} · ${durationLabel(
      durationValue,
      durationUnit,
    )}`,
    tone: "neutral",
  };
}

/** "Draft for 27 days" — age is the only clock a draft is on. */
export function draftAge(createdAt: string, now = Date.now()): string {
  const created = new Date(createdAt).getTime();
  if (Number.isNaN(created)) return "Draft";
  const days = Math.floor((now - created) / 86_400_000);
  if (days <= 0) return "Draft since today";
  return `Draft for ${plural(days, "day")}`;
}
