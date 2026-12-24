import { formatDate, formatDateShort } from "@/lib/format";

/**
 * Calendar-day labels for the RFQ detail screen.
 *
 * These are names of days, not instants, but they use the shared formatter so
 * the same date reads the same way on every screen.
 */

/** "09-Dec" — a named calendar day. */
export const dayMonth = formatDateShort;

/** "18-Nov-2026" — a named start date. */
export const startDateLabel = formatDate;
