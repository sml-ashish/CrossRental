import { api } from "@/lib/api";
import type { RfqStatus } from "@/lib/rfqs";

/**
 * Client for the vendor's own RFQs (brief 7.8, M5).
 *
 * This module talks to `/api/vendor/rfqs`, which is scoped server-side by the
 * token's vendor id. Thread offers do not live here: they use `lib/threads.ts`
 * and the shared `/api/threads` surface.
 */

export type RateBasis = "PER_DAY" | "PER_MONTH";
export type DurationUnit = "DAYS" | "MONTHS";
export type DistanceMethod = "road" | "straight_line";
/** Server-owned rollup of this vendor's quote threads on one RFQ. */
export type VendorRfqStatus = "YOUR_TURN" | "AWAITING_SML" | "AWARDED" | "CLOSED";

export const RATE_BASIS_LABELS: Record<RateBasis, string> = {
  PER_DAY: "Per day",
  PER_MONTH: "Per month",
};

export interface VendorInboxRow {
  recipientId: string;
  rfqId: string;
  rfqNumber: string;
  rfqStatus: RfqStatus;
  craneType: string;
  craneTypeName: string;
  capacityT: number;
  siteLocation: string;
  siteStateCode: string;
  siteStateName: string;
  requiredStartDate: string;
  durationValue: number;
  durationUnit: DurationUnit;
  firstViewedAt: string | null;
  unread: boolean;
  /** Server-owned thread facts; the list never derives a response status. */
  quoted: boolean;
  rollupStatus: VendorRfqStatus;
  threadCount: number;
  needsMyActionCount: number;
  quotationCount: number;
  latestQuotationTotal: number | null;
  /** The vendor's own live cranes that fit this RFQ's type and capacity. */
  /** The vendor's Available cranes of this type within ±50 t, and how many are free for the whole hire. */
  matchingCranes: { fit: number; freeForPeriod: number; nextFreeDate: string | null };
  /** The newest thing that happened on this RFQ, worded for the vendor. */
  lastActivity: { at: string; text: string; by: "vendor" | "sml" | "system" };
  /** The oldest crane quote waiting on the vendor; null when nothing is. */
  actionThreadId: string | null;
  /** Waiting crane quotes whose newest offer is an SML counter. */
  pendingCounterCount: number;
  /** When the oldest waiting crane quote started waiting on the vendor. */
  waitingSince: string | null;
}

export interface VendorRfqDetail {
  rfq: {
    rfqId: string;
    rfqNumber: string;
    enquiryNo: string;
    lineNo: string;
    craneType: string;
    craneTypeName: string;
    capacityT: number;
    capacityNote: string | null;
    applicationDescription: string | null;
    loadDescription: string | null;
    mainBoomM: number | null;
    jibLengthM: number | null;
    liftLoadT: number | null;
    workingRadiusM: number | null;
    fixedJibM: number | null;
    luffingJibM: number | null;
    windJibM: number | null;
    startDateTbc: boolean;
    siteLocation: string;
    siteStateCode: string;
    siteStateName: string;
    sitePincode: string | null;
    requiredStartDate: string;
    durationValue: number;
    durationUnit: DurationUnit;
    configuration: string | null;
    /** Cranes SML tagged for this vendor on this RFQ. */
    taggedCraneIds?: string[];
    commercialTerms: {
      otCharges: string | null;
      breakdownTerms: string | null;
      dieselScope: string | null;
      workingHoursShift: string | null;
      accommodationConveyance: string | null;
      paymentTerms: string | null;
      mobilisationTerms: string | null;
      supportCrane: string | null;
      steelMatsGroundPrep: string | null;
      ehsHrRequirements: string | null;
      insuranceTerms: string | null;
      extensionClause: string | null;
      extra: Record<string, string | number | boolean | null> | null;
    };
    smlContact: { name: string | null; mobile: string | null; email: string | null };
    locked: boolean;
    notes: string | null;
  };
  response: {
    rollupStatus: VendorRfqStatus;
    quoted: boolean;
    threadCount: number;
    /** Counters this vendor accepted and left with SML for the final decision. */
    acceptedCount: number;
    needsMyActionCount: number;
    awaitingVendorCount: number;
    canRespond: boolean;
  };
}

const EXTRA_TERM_LABELS: Record<string, string> = {
  demobilisationTerms: "Demobilisation terms",
  additionalManpowerScope: "Additional manpower",
  intraSiteMovementScope: "Intra-site movement",
  prereleaseTerms: "Pre-release terms",
  ppeScope: "PPE",
  rowScope: "Right of way (ROW)",
};

function humanizeExtraKey(key: string): string {
  return key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .replace(/^\w/, (c) => c.toUpperCase());
}

/** Flattens the extra-terms bag into labelled rows, dropping blanks. */
export function extraTermRows(
  extra: Record<string, string | number | boolean | null> | null | undefined,
): { key: string; label: string; value: string }[] {
  if (!extra) return [];
  return Object.entries(extra)
    .filter(([, value]) => value !== null && value !== undefined && String(value).trim() !== "")
    .map(([key, value]) => ({
      key,
      label: EXTRA_TERM_LABELS[key] ?? humanizeExtraKey(key),
      value: String(value),
    }));
}

export function listVendorRfqs(query: { status?: string; search?: string } = {}) {
  const params = new URLSearchParams();
  if (query.status) params.set("status", query.status);
  if (query.search) params.set("search", query.search);
  const suffix = params.toString();
  return api<{ rfqs: VendorInboxRow[] }>(`/vendor/rfqs${suffix ? `?${suffix}` : ""}`);
}

export function getVendorRfq(rfqId: string) {
  return api<VendorRfqDetail>(`/vendor/rfqs/${rfqId}`);
}

/** Indian rupees, in the digit grouping vendors use. */
export function formatInr(value: number | null | undefined, fractionDigits = 2): string {
  if (value === null || value === undefined) return "—";
  return `₹${value.toLocaleString("en-IN", {
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
  })}`;
}
