import { api } from "@/lib/api";
import type { ThreadStatus } from "@/lib/threads";

/**
 * The vendor's own cranes across its live RFQs (`/api/vendor/crane-quotes`):
 * the latest offer on each crane quote (its own or SML's counter), and clash
 * warnings. Only the signed-in vendor's rows; never another vendor's prices.
 */

export interface VendorCraneQuote {
  threadId: string;
  threadVersion: number;
  status: ThreadStatus;
  /** An SML counter waiting on the vendor that the crane is free to accept. */
  canAccept: boolean;
  /** Why a waiting SML counter cannot be accepted (booked / already promised elsewhere). */
  acceptBlockedReason: string | null;
  rfq: {
    id: string;
    rfqNumber: string;
    siteLocation: string;
    siteStateName: string | null;
    requiredStartDate: string;
    startDateTbc: boolean;
    durationValue: number;
    durationUnit: string;
    window: { start: string; end: string } | null;
  };
  latest: {
    offeredBy: "VENDOR" | "SML";
    version: number;
    rentalRate: number;
    rateBasis: "PER_DAY" | "PER_MONTH";
    dailyRate: number;
    mobilisationCharges: number;
    demobilisationCharges: number;
    totalQuotedValue: number;
    submittedAt: string;
  };
  clashes: {
    booked: { start: string; end: string; type: "BOOKED" | "BLOCKED" } | null;
    overlapsWith: string[];
    /** The overlapping RFQ whose counter the vendor already accepted for this crane. */
    acceptedOverlap: string | null;
  };
}

export interface VendorCraneQuotes {
  crane: {
    id: string;
    serialRegistrationNo: string;
    craneCode: string;
    typeOfCraneCode: string;
    capacityT: number;
    make: string | null;
    model: string | null;
  };
  quotes: VendorCraneQuote[];
}

export const VENDOR_CRANE_QUOTES_KEY = ["vendor-crane-quotes"] as const;

export function getVendorCraneQuotes(): Promise<{ cranes: VendorCraneQuotes[] }> {
  return api("/vendor/crane-quotes");
}

/** SML has countered and is waiting on the vendor, whether or not it can be accepted. */
export function counterAwaitingVendor(quote: VendorCraneQuote): boolean {
  return quote.status === "WAITING_FOR_VENDOR" && quote.latest.offeredBy === "SML";
}
