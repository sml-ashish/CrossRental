import { api } from "@/lib/api";
import { CRANE_STATUS_LABELS, type CraneStatus } from "@/lib/craneStatus";

/**
 * Client for the booking calendar endpoint (P2, brief 6.17).
 *
 * The calendar answers one question — what is this crane doing on this day —
 * across SML and vendor cranes. Reservations win the day: a booking is a
 * commitment, so it reads RESERVED (or UNDER_MAINTENANCE for a manual hold)
 * before a crane's own status is consulted. A day is always one of the five
 * crane statuses. Nothing here writes; blocking and releasing live with the
 * reservation endpoints.
 */

export type CalendarDayState = CraneStatus;

export interface CalendarDay {
  date: string;
  state: CalendarDayState;
  reservationId: string | null;
}

export interface CalendarCrane {
  craneId: string;
  craneLabel: string;
  serialRegistrationNo: string;
  craneCode: string;
  vendorId: string;
  vendorName: string;
  craneTypeCode: string;
  craneTypeName: string;
  capacityT: number;
  stateCode: string;
  stateName: string;
  currentLocation: string;
  currentStatus: string;
  days: CalendarDay[];
}

export interface CalendarView {
  from: string;
  to: string;
  /** One column header per day in the range. */
  days: string[];
  cranes: CalendarCrane[];
}

export interface CalendarFilters {
  from: string;
  to: string;
  craneType?: string;
  vendorId?: string;
  region?: string;
  location?: string;
  /** Narrows the range to one crane (its detail screen, or the vendor view). */
  craneId?: string;
}

export function getBookingCalendar(filters: CalendarFilters): Promise<{ calendar: CalendarView }> {
  const params = new URLSearchParams();
  params.set("from", filters.from);
  params.set("to", filters.to);
  if (filters.craneType) params.set("craneType", filters.craneType);
  if (filters.vendorId) params.set("vendorId", filters.vendorId);
  if (filters.region) params.set("region", filters.region);
  if (filters.location) params.set("location", filters.location);
  if (filters.craneId) params.set("craneId", filters.craneId);
  return api(`/reservations/calendar?${params.toString()}`);
}

/**
 * The signed-in vendor's own calendar.
 *
 * A separate path from the internal one on purpose: the backend takes the
 * vendor from the token and ignores any `vendorId` in the query, so this client
 * cannot be used to look at another vendor's fleet even if a filter were passed
 * by mistake. The response shape is the same, so the screens share their types.
 */
export function getVendorBookingCalendar(
  filters: Pick<CalendarFilters, "from" | "to" | "craneId">,
): Promise<{ calendar: CalendarView }> {
  const params = new URLSearchParams();
  params.set("from", filters.from);
  params.set("to", filters.to);
  if (filters.craneId) params.set("craneId", filters.craneId);
  return api(`/vendors/me/booking-calendar?${params.toString()}`);
}

export const DAY_STATE_LABELS: Record<CalendarDayState, string> = CRANE_STATUS_LABELS;

/** One colour per status for every calendar strip, dot and legend. */
/** Grouped by meaning: green free, blue committed, cyan/violet moving, amber/red out of service. */
export const DAY_STATE_TONES: Record<CalendarDayState, string> = {
  AVAILABLE: "bg-emerald-500/70",
  NOT_AVAILABLE: "bg-red-500",
  RESERVED: "bg-blue-500",
  UNDER_MAINTENANCE: "bg-amber-500",
  MOBILIZATION_IN_PROGRESS: "bg-cyan-500",
  ON_RENT: "bg-indigo-500",
  DEMOBILIZATION_IN_PROGRESS: "bg-violet-500",
};

/** The calendar's legend order: the seven statuses in their decided order. */
export const DAY_STATES: CalendarDayState[] = [
  "AVAILABLE",
  "NOT_AVAILABLE",
  "RESERVED",
  "UNDER_MAINTENANCE",
  "MOBILIZATION_IN_PROGRESS",
  "ON_RENT",
  "DEMOBILIZATION_IN_PROGRESS",
];
