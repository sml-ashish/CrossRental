import type { StatusPillTone } from "@/components/ui/status-pill";
import type { VendorRfqStatus } from "@/lib/quotations";

/**
 * The only vendor-facing RFQ statuses. The server owns the value; this file
 * only names and colours it, so the inbox and the detail header stay identical.
 */
export const VENDOR_STATUS_VALUES = [
  "YOUR_TURN",
  "AWAITING_SML",
  "AWARDED",
  "CLOSED",
] as const;

export function isVendorRfqStatus(value: unknown): value is VendorRfqStatus {
  return (
    typeof value === "string" &&
    (VENDOR_STATUS_VALUES as readonly string[]).includes(value)
  );
}

export const VENDOR_STATUS_LABELS: Record<VendorRfqStatus, string> = {
  YOUR_TURN: "Awaiting your response",
  AWAITING_SML: "Awaiting SML",
  AWARDED: "Awarded",
  CLOSED: "Closed",
};

/** One home for the vendor response wording used outside the status pill. */
export const VENDOR_RESPONSE_COPY = {
  sortFirst: "Needs your response first",
  sendQuote: "Send your quote",
  counterReceived: (total: string) =>
    `SML sent a counter of ₹${total} — send your revised quote`,
} as const;

export const VENDOR_STATUS_TONES: Record<VendorRfqStatus, StatusPillTone> = {
  YOUR_TURN: "amber",
  AWAITING_SML: "blue",
  AWARDED: "emerald",
  CLOSED: "muted",
};
