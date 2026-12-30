import { BASE_URL, api, apiUpload, getStoredToken } from "@/lib/api";

/**
 * The single quote-thread client.
 *
 * Threads replace the old offer-counter flow. One thread exists for each
 * (RFQ, vendor, crane); every offer on it is an ordinary quotation version with
 * a server-computed total. The client sends structured terms only, and it renders
 * buttons solely from `allowedActions`.
 */

export type ThreadStatus =
  | "WAITING_FOR_VENDOR"
  | "WAITING_FOR_SML"
  | "VENDOR_ACCEPTED"
  | "AWARDED"
  | "CLOSED";

export type ThreadAction =
  | "send_quote"
  | "update_offer"
  | "counter"
  | "edit_counter"
  | "log_vendor_offer"
  | "accept"
  | "reject"
  | "withdraw"
  | "decline"
  | "close";

export type OfferAction = Extract<
  ThreadAction,
  "send_quote" | "update_offer" | "counter" | "edit_counter" | "log_vendor_offer"
>;

export type OfferParty = "SML" | "VENDOR";

export type RateBasis = "PER_DAY" | "PER_MONTH";

export type TaxBasis = "EXCLUSIVE_OF_GST" | "INCLUSIVE_OF_GST";

export type OfferSource = "PORTAL" | "EMAIL" | "WHATSAPP" | "MANUAL";

export type OfferChannel = "EMAIL" | "WHATSAPP" | "PHONE";

export interface OfferAttachment {
  id: string;
  kind: string;
  fileName: string;
  mimeType: string | null;
  sizeBytes: number | null;
}

export type DistanceMethod = "road" | "straight_line";

export interface OfferWarning {
  code: string;
  message: string;
}

/** Structured terms only. A total is never sent by the browser. */
export interface OfferTerms {
  rentalRate: number;
  rateBasis: RateBasis;
  mobilisationCharges: number;
  demobilisationCharges: number;
  taxBasis: TaxBasis;
  availableFrom: string | null;
  availabilityConfirmed: boolean;
  deviationText: string | null;
  message: string | null;
}

export interface OfferView extends OfferTerms {
  id: string;
  threadId: string;
  version: number;
  offeredBy: OfferParty;
  source: OfferSource;
  onBehalfOfVendor: boolean;
  /** Provenance when SML logged this offer for the vendor. */
  channel: OfferChannel | null;
  receivedAt: string | null;
  attachments: OfferAttachment[];
  totalQuotedValue: number;
  calculationNote: string | null;
  warnings: OfferWarning[];
  submittedAt: string;
  isLatest: boolean;
  craneLocationSnapshot: Record<string, unknown> | null;
  distanceToSiteKm: number | null;
  distanceMethod: DistanceMethod | null;
}

export interface ThreadSummary {
  id: string;
  rfqId: string;
  vendorId: string;
  vendorName: string;
  craneId: string;
  craneLabel: string;
  serialRegistrationNo: string;
  craneCode: string;
  status: ThreadStatus;
  /** The concurrency token; it can move without a new offer, e.g. acceptance. */
  version: number;
  closedReason: string | null;
  currentOffer: OfferView | null;
  quoted: boolean;
  lastActivityAt: string;
  distanceToSiteKm: number | null;
  allowedActions: ThreadAction[];
  /** False when the crane has no load chart on file: the quote form then asks for one. */
  craneHasLoadChart: boolean;
  /** Why SML's Accept & award would be refused right now, or null. */
  awardBlocker: string | null;
  /** Latest failed proactive WhatsApp notice on this thread (SML users only; null otherwise). */
  whatsappDelivery?: { kind: string; label: string; error: string | null; updatedAt: string } | null;
}

export interface ThreadRfqSummary {
  rfqNumber: string;
  status: string;
  craneType: string;
  capacityT: number;
  siteLocation: string;
  requiredStartDate: string;
  durationValue: number;
  durationUnit: string;
}

export interface ThreadDetail {
  thread: ThreadSummary & {
    offers: OfferView[];
    rfq: ThreadRfqSummary;
    /** Offer rate bounds per basis; the quote form validates against these. */
    rateLimits: RateLimits;
  };
}

/** Allowed rental-rate bounds per rate basis (₹), from the server settings. */
export type RateLimits = Record<RateBasis, { min: number; max: number }>;

export interface ThreadList {
  threads: ThreadSummary[];
  quotedCount: number;
  threadCount: number;
  needsMyActionCount: number;
}

/** A crane record the vendor can start a quote with, owned by anyone. */
export interface QuoteCrane {
  id: string;
  vendorId: string;
  vendorName: string;
  isOwn: boolean;
  serialRegistrationNo: string;
  craneCode: string;
  typeOfCraneCode: string;
  typeOfCraneName: string;
  capacityT: number;
  currentLocation: string;
  make: string | null;
  model: string | null;
  currentStatus: string;
  availableFrom: string | null;
  /** Why it cannot be quoted yet (type, or a status/date problem); empty when it can. */
  blockers: Array<{ code: string; message: string }>;
}

/** Whether a thread's crane can be quoted now, by type and status (decided 2026-12-14). */
export interface CraneQuoteCheck {
  craneId: string;
  currentStatus: string;
  availableFrom: string | null;
  blockers: Array<{ code: string; message: string }>;
  /** The vendor's own crane with a status/date problem, which they can fix here. */
  canFixStatus: boolean;
}

export function getCraneQuoteCheck(threadId: string) {
  return api<CraneQuoteCheck>(`/threads/${threadId}/crane-check`);
}

export interface ThreadPreview {
  totalQuotedValue: number;
  calculationNote: string;
  warnings: OfferWarning[];
  notes: string[];
}

export interface OfferSubmitInput extends OfferTerms {
  action?: OfferAction;
  expectedVersion: number;
  acknowledgeWarnings: boolean;
  onBehalfOfVendor?: boolean;
  source?: OfferSource;
  /** Required when action is "log_vendor_offer". */
  channel?: OfferChannel;
  receivedAt?: string;
  attachment?: {
    fileRef: string;
    fileName: string;
    mimeType: string;
    sizeBytes: number;
  };
}

export interface VersionResult {
  result: {
    threadId: string;
    offerId: string;
    version: number;
    status: ThreadStatus;
  };
}

export interface CloseResult {
  result: {
    threadId: string;
    status: ThreadStatus;
    closedReason: string;
    version: number;
  };
}

export type AcceptResult =
  | {
      /** SML accepted the offer: the shared award path ran. */
      result: {
        rejectedCount: number;
        notifiedAwarded: number;
        notifiedRejected: number;
      };
    }
  | {
      /** A vendor accepted SML's counter; SML still decides whether to award. */
      result: {
        threadId: string;
        quotationId: string;
        status: ThreadStatus;
        version: number;
      };
    };

/**
 * The thread version is the concurrency token. It moves on every write,
 * including a vendor's acceptance, which records a decision without appending
 * a new offer — so it cannot be inferred from the current offer alone.
 */
export function expectedVersionOf(thread: ThreadSummary): number {
  return thread.version;
}

export function listRfqThreads(rfqId: string) {
  return api<ThreadList>(`/rfqs/${rfqId}/threads`);
}

/** The vendor's own active cranes it may quote on this RFQ. */
export function listQuoteCranes(rfqId: string) {
  return api<{ cranes: QuoteCrane[] }>(`/rfqs/${rfqId}/threads/candidates`);
}

/**
 * Starts a quote on a crane the vendor picked. SML's tagged cranes are a
 * shortlist, not a limit, so this is the way a vendor answers with any machine
 * that is not already in the RFQ.
 */
export function startRfqThread(rfqId: string, craneId: string) {
  return api<{ thread: ThreadSummary }>(`/rfqs/${rfqId}/threads`, {
    method: "POST",
    body: { craneId },
  });
}

export function getThread(threadId: string) {
  return api<ThreadDetail>(`/threads/${threadId}`);
}

export function previewThreadOffer(threadId: string, terms: OfferTerms) {
  return api<{ result: ThreadPreview }>(`/threads/${threadId}/offers/preview`, {
    method: "POST",
    body: terms,
  });
}

export function postThreadOffer(threadId: string, input: OfferSubmitInput) {
  return api<VersionResult>(`/threads/${threadId}/offers`, {
    method: "POST",
    body: input,
  });
}

/** Uploads the vendor's quote document for a logged offer (SML only). */
export function uploadQuoteDocument(threadId: string, file: File) {
  return apiUpload<{ attachment: { fileRef: string; fileName: string; mimeType: string; sizeBytes: number } }>(
    `/threads/${threadId}/quote-document`,
    file,
    { method: "POST" },
  );
}

/** Download URL for a quotation attachment (requires the auth token). */
export function quotationAttachmentUrl(threadId: string, attachmentId: string): string {
  return `/threads/${threadId}/attachments/${attachmentId}`;
}

/** Downloads a quotation attachment through the authenticated API. */
export async function downloadQuotationAttachment(
  threadId: string,
  attachment: OfferAttachment,
): Promise<void> {
  const base = BASE_URL;
  const response = await fetch(`${base}${quotationAttachmentUrl(threadId, attachment.id)}`, {
    headers: { Authorization: `Bearer ${getStoredToken() ?? ""}` },
  });
  if (!response.ok) throw new Error("The attachment could not be downloaded.");
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = attachment.fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export function acceptThreadOffer(
  threadId: string,
  input: { expectedVersion: number; confirm?: boolean; reason?: string | null },
) {
  return api<AcceptResult>(`/threads/${threadId}/accept`, { method: "POST", body: input });
}

export function rejectThreadOffer(
  threadId: string,
  input: { expectedVersion: number; reason: string },
) {
  return api<CloseResult>(`/threads/${threadId}/reject`, { method: "POST", body: input });
}

export function withdrawThreadOffer(
  threadId: string,
  input: { expectedVersion: number; reason?: string | null },
) {
  return api<CloseResult>(`/threads/${threadId}/withdraw`, { method: "POST", body: input });
}

export function declineThreadOffer(
  threadId: string,
  input: { expectedVersion: number; reason?: string | null },
) {
  return api<CloseResult>(`/threads/${threadId}/decline`, { method: "POST", body: input });
}

export function closeThreadOffer(
  threadId: string,
  input: { expectedVersion: number; reason?: string | null },
) {
  return api<CloseResult>(`/threads/${threadId}/close`, { method: "POST", body: input });
}
