import { formatInr } from "@/lib/format";

/**
 * The vendor's response copy — actions and guidance, never status names.
 *
 * The RFQ's own status (Open / Awarded / Expired / Cancelled) is named with
 * `RFQ_STATUS_LABELS` on both sides, and each crane quote's status with
 * `threadStatusLabel`; this file only words what the vendor can do next.
 */
export const VENDOR_RESPONSE_COPY = {
  sortFirst: "Needs your response first",
  sendQuote: "Send your quote",
  counterReceived: (total: number) =>
    `SML sent a counter of ${formatInr(total)} — send your revised quote`,
} as const;
