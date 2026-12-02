import type { BadgeTone } from "@/components/ui/badge";
import type { OfferParty, ThreadStatus } from "@/lib/threads";

/**
 * Shared words and tones for quote threads. Both audiences read the same
 * status and offer vocabulary, even though each sees only its own actions.
 */

export function inr(value: number): string {
  return value.toLocaleString("en-IN", { maximumFractionDigits: 2 });
}

export const THREAD_STATUS_LABELS: Record<ThreadStatus, string> = {
  WAITING_FOR_VENDOR: "Awaiting vendor",
  WAITING_FOR_SML: "Awaiting SML",
  VENDOR_ACCEPTED: "Counter accepted",
  AWARDED: "Awarded",
  CLOSED: "Closed",
};

export function threadStatusTone(status: ThreadStatus): BadgeTone {
  switch (status) {
    case "WAITING_FOR_VENDOR":
      return "amber";
    case "WAITING_FOR_SML":
      return "blue";
    case "VENDOR_ACCEPTED":
      return "purple";
    case "AWARDED":
      return "emerald";
    case "CLOSED":
      return "neutral";
  }
}

const THREAD_CLOSED_REASON_LABELS: Record<string, string> = {
  WITHDRAWN_BY_VENDOR: "Withdrawn by vendor",
  DECLINED_BY_VENDOR: "Declined by vendor",
  REJECTED_BY_SML: "Closed by SML",
  OTHER_VENDOR_AWARDED: "Another quotation accepted",
  RFQ_CANCELLED: "RFQ cancelled",
};

/** The backend's closed reason, in words; null means the thread is still open. */
export function closedReasonLabel(reason: string | null | undefined): string | null {
  if (!reason) return null;
  return THREAD_CLOSED_REASON_LABELS[reason] ?? reason.replaceAll("_", " ").toLowerCase();
}

export function offerPartyLabel(party: OfferParty, onBehalfOfVendor = false): string {
  if (party === "VENDOR" || onBehalfOfVendor) return "Vendor";
  return "SML";
}

export const RATE_BASIS_OPTIONS = [
  { value: "PER_DAY", label: "Per day" },
  { value: "PER_MONTH", label: "Per month" },
  { value: "LUMP_SUM", label: "Lump sum" },
] as const;

export const TAX_BASIS_OPTIONS = [
  { value: "EXCLUSIVE_OF_GST", label: "Exclusive of GST" },
  { value: "INCLUSIVE_OF_GST", label: "Inclusive of GST" },
] as const;

/** The backend asks for acknowledgement whenever it returns any warning. */
export function needsWarningAcknowledgement(warnings: Array<{ code: string }>): boolean {
  return warnings.length > 0;
}

export function distanceLabel(km: number | null): string {
  if (km === null || !Number.isFinite(km)) return "—";
  const nearestKm = Math.trunc(km + 0.5);
  return km >= 100
    ? `≈ ${nearestKm.toLocaleString("en-IN")} km`
    : `≈ ${nearestKm} km`;
}

export function offerDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export function shortOfferDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}
