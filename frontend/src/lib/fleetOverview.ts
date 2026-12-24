import { api } from "@/lib/api";
import type { Crane } from "@/lib/fleet";

/**
 * The Fleet screen (SML): every approved vendor's crane with its quote counts,
 * one crane's quotations across RFQs as day rates, and the enquiries it has
 * fulfilled. Marking and awarding use the RFQ routes, so their
 * rules are the server's, not this screen's.
 */

export interface FleetCraneStats {
  liveQuotes: number;
  lowestLiveTotal: number | null;
  awarded: number;
  fulfilled: number;
  /** Tagged on at least one open RFQ, quoted or not. */
  onOpenRfq: boolean;
}

export type FleetCrane = Crane & { stats: FleetCraneStats };

export function getFleetOverview(): Promise<{ cranes: FleetCrane[]; staleAfterDays: number }> {
  return api("/cranes/overview");
}

export type QuoteStatus = "SUBMITTED" | "WITHDRAWN" | "REJECTED" | "AWARDED";

export interface CraneQuote {
  quotationId: string;
  version: number;
  status: QuoteStatus;
  rfq: {
    id: string;
    rfqNumber: string;
    status: "DRAFT" | "OPEN" | "AWARDED" | "CANCELLED";
    quantity: number;
    awardedCount: number;
    siteLocation: string;
    requiredStartDate: string;
    startDateTbc: boolean;
    durationValue: number;
    durationUnit: string;
  };
  enquiry: { id: string; enquiryNo: string; lineNo: number } | null;
  vendorName: string | null;
  rentalRate: number;
  rateBasis: "PER_DAY" | "PER_MONTH";
  dailyRate: number;
  mobilisationCharges: number;
  demobilisationCharges: number;
  totalQuotedValue: number;
  taxBasis: string;
  distanceToSiteKm: number | null;
  availabilityConfirmed: boolean;
  availableFrom: string | null;
  acceptsCommercialTerms: boolean;
  deviationText: string | null;
  markReasonCode: string | null;
  markReasonText: string | null;
  submittedAt: string;
  clash: { startDate: string; endDate: string } | null;
  canAward: boolean;
  /** Why a submitted quotation cannot be awarded, or null. */
  awardBlocker: string | null;
  canMark: boolean;
}

export function getCraneQuotes(craneId: string): Promise<{ quotes: CraneQuote[] }> {
  return api(`/cranes/${craneId}/quotes`);
}

export interface FulfilledEnquiry {
  reservationId: string;
  startDate: string;
  endDate: string;
  enquiry: {
    id: string;
    enquiryNo: string;
    lineNo: number;
    shipToCity: string;
    siteStateName: string | null;
  };
  rfqNumber: string | null;
  rentalRate: number | null;
  rateBasis: "PER_DAY" | "PER_MONTH" | null;
  totalQuotedValue: number | null;
}

export function getCraneFulfilled(craneId: string): Promise<{ enquiries: FulfilledEnquiry[] }> {
  return api(`/cranes/${craneId}/fulfilled`);
}

/** Mark a quotation Rejected (the comparison mark; the award is separate). */
export function rejectQuotation(
  rfqId: string,
  quotationId: string,
  reasonText: string,
): Promise<unknown> {
  return api(`/rfqs/${rfqId}/quotations/${quotationId}/mark`, {
    method: "POST",
    body: { status: "REJECTED", ...(reasonText.trim() ? { reasonText: reasonText.trim() } : {}) },
  });
}
