import type { BadgeTone } from "@/components/ui/badge";
import { formatDate, formatDateTime } from "@/lib/format";
import type { OfferParty, ThreadStatus } from "@/lib/threads";

/**
 * Shared words and tones for quote threads. Both audiences read the same
 * status and offer vocabulary, even though each sees only its own actions:
 * Awaiting quote → Quoted → Countered → Accepted → Awarded / Not awarded /
 * Declined.
 */

export const THREAD_STATUS_LABELS: Record<ThreadStatus, string> = {
  WAITING_FOR_VENDOR: "Awaiting quote",
  WAITING_FOR_SML: "Quoted",
  VENDOR_ACCEPTED: "Accepted",
  AWARDED: "Awarded",
  CLOSED: "Not awarded",
};

const THREAD_CLOSED_REASON_LABELS: Record<string, string> = {
  DECLINED_BY_VENDOR: "Declined",
  WITHDRAWN_BY_VENDOR: "Withdrawn",
  REJECTED_BY_SML: "Not awarded",
  OTHER_VENDOR_AWARDED: "Not awarded",
  OTHER_CRANE_AWARDED: "Not awarded",
  RFQ_CANCELLED: "RFQ cancelled",
  RFQ_EXPIRED: "RFQ expired",
};

/**
 * One label for a crane quote, whichever side reads it. The standing offer's
 * author turns a waiting thread into "Countered"; a closed thread's reason
 * names the outcome ("Declined", "Not awarded", "RFQ cancelled", …).
 */
export function threadStatusLabel(
  status: ThreadStatus,
  offeredBy?: OfferParty | null,
  closedReason?: string | null,
): string {
  if (status === "WAITING_FOR_VENDOR" && offeredBy === "SML") return "Countered";
  if (status === "CLOSED" && closedReason) {
    return THREAD_CLOSED_REASON_LABELS[closedReason] ?? "Not awarded";
  }
  return THREAD_STATUS_LABELS[status];
}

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

/** The backend's closed reason, in words; null means the thread is still open. */
export function closedReasonLabel(reason: string | null | undefined): string | null {
  if (!reason) return null;
  return THREAD_CLOSED_REASON_LABELS[reason] ?? reason.replaceAll("_", " ").toLowerCase();
}

export function offerPartyLabel(party: OfferParty, onBehalfOfVendor = false): string {
  if (party === "VENDOR" || onBehalfOfVendor) return "Vendor";
  return "SML";
}

/** The channel an offer SML logged for the vendor was received on. */
export const CHANNEL_LABELS: Record<string, string> = {
  EMAIL: "email",
  PHONE: "phone",
  WHATSAPP: "WhatsApp",
};

export const RATE_BASIS_OPTIONS = [
  { value: "PER_DAY", label: "Per day" },
  { value: "PER_MONTH", label: "Per month" },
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
  if (km < 1) return "Under 1 km";
  const nearestKm = Math.trunc(km + 0.5);
  return km >= 100
    ? `≈ ${nearestKm.toLocaleString("en-IN")} km`
    : `≈ ${nearestKm} km`;
}

export const offerDate = formatDateTime;
export const shortOfferDate = formatDate;
