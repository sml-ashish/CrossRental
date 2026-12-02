import { api } from "@/lib/api";

/**
 * Client for the booking calendar endpoint (P2, brief 6.17).
 *
 * The calendar answers one question — what is this crane doing on this day —
 * across SML and vendor cranes. Reservations win the day: a booking is a
 * commitment, so it reads RESERVED or HIRED before a crane's own status is
 * consulted. Nothing here writes; blocking and releasing live with the
 * reservation endpoints.
 */

export type CalendarDayState =
  | "FREE"
  | "RESERVED"
  | "HIRED"
  | "BLOCKED"
  | "UNAVAILABLE";

export type CalendarOwnershipType = "SML" | "VENDOR";

export interface CalendarDay {
  date: string;
  state: CalendarDayState;
  reservationId: string | null;
}

export interface CalendarCrane {
  craneId: string;
  craneLabel: string;
  serialRegistrationNo: string;
  vendorId: string;
  vendorName: string;
  ownershipType: CalendarOwnershipType;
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
  ownershipType?: CalendarOwnershipType;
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
  if (filters.ownershipType) params.set("ownershipType", filters.ownershipType);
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

export const DAY_STATE_LABELS: Record<CalendarDayState, string> = {
  FREE: "Free",
  RESERVED: "Reserved",
  HIRED: "Hired",
  BLOCKED: "Blocked",
  UNAVAILABLE: "Under maintenance",
};
