/**
 * Calendar-day labels for the RFQ detail screen.
 *
 * Dates printed here are named days, not instants: they come from the brief and
 * are read in UTC so a start date does not shift when viewed from another zone.
 */

function valid(iso: string | null): Date | null {
  if (!iso) return null;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** "20 Nov" — a calendar day, read in UTC like the rest of the brief's dates. */
export function dayMonth(iso: string | null): string {
  const date = valid(iso);
  if (!date) return "—";
  return date.toLocaleDateString("en-IN", {
    timeZone: "UTC",
    day: "numeric",
    month: "short",
  });
}

/** "18 Nov 2026" — a start date, printed as the calendar day it names. */
export function startDateLabel(iso: string | null): string {
  const date = valid(iso);
  if (!date) return "—";
  return date.toLocaleDateString("en-IN", {
    timeZone: "UTC",
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}
