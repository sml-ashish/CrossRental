import { api } from "@/lib/api";
import type { RfqLineFieldKey } from "@/lib/rfqLineFields";
import type { ThreadStatus } from "@/lib/threads";

/**
 * Client for the internal RFQ endpoints (brief 7.9, M4).
 *
 * Nothing here decides who may see an RFQ or resolve an email address — the
 * backend owns both (brief 6.6, 6.7). Notably `sendRfq` takes vendor *ids*, never
 * addresses: the server looks up each vendor's own active user and ignores
 * anything the client tried to add, because the mail carries the customer's
 * requirement and must not be deliverable to an arbitrary address.
 *
 * Distances arrive with their method attached. `distanceApproximate` is the
 * flag the UI must render: brief 6.9 requires a straight-line fallback to be
 * labelled as an approximation rather than presented as a road distance.
 */

export type RfqStatus = "DRAFT" | "OPEN" | "AWARDED" | "CANCELLED" | "EXPIRED";
export type MessageChannel = "EMAIL" | "WHATSAPP";
export type QuoteSource = "PORTAL" | "EMAIL" | "WHATSAPP" | "MANUAL";
export type DurationUnit = "DAYS" | "MONTHS";
export type DistanceMethod = "road" | "straight_line" | null;

export const RFQ_STATUS_LABELS: Record<RfqStatus, string> = {
  DRAFT: "Draft",
  OPEN: "Open",
  AWARDED: "Awarded",
  CANCELLED: "Cancelled",
  EXPIRED: "Expired",
};

export interface RfqSiteState {
  code: string;
  name: string;
}

export interface Rfq {
  id: string;
  rfqNumber: string;
  enquiryNo: string;
  lineNo: string;
  /** The native enquiry line this RFQ was raised against, when it has one. */
  enquiryLineId: string | null;
  craneType: string;
  craneTypeRef: { name: string } | null;
  capacityT: number;
  capacityNote: string | null;
  applicationDescription: string | null;
  loadDescription: string | null;
  /** Optional enquiry-line fields included in this RFQ. */
  includedLineFields: RfqLineFieldKey[];
  mainBoomM: number | null;
  jibLengthM: number | null;
  /** Line-item measures included only when the sales user picked them. */
  liftLoadT: number | null;
  liftHeightM: number | null;
  workingRadiusM: number | null;
  fixedJibM: number | null;
  luffingJibM: number | null;
  windJibM: number | null;
  startDateTbc: boolean;
  workingDaysPerMonth: number | null;
  siteLocation: string;
  siteStateCode: string;
  siteState: RfqSiteState | null;
  sitePincode: string | null;
  siteLatitude: number | null;
  siteLongitude: number | null;
  siteCoordinateSource: "auto" | "manual" | null;
  /** True until a pin exists, which is what suppresses every distance (brief 6.9). */
  siteLocationUnverified: boolean;
  requiredStartDate: string;
  durationValue: number;
  durationUnit: DurationUnit;
  configuration: string | null;
  otCharges: string | null;
  breakdownTerms: string | null;
  dieselScope: string | null;
  workingHoursShift: string | null;
  craneAgeCriteriaYears: number | null;
  accommodationConveyance: string | null;
  paymentTerms: string | null;
  mobilisationTerms: string | null;
  supportCrane: string | null;
  steelMatsGroundPrep: string | null;
  ehsHrRequirements: string | null;
  insuranceTerms: string | null;
  extensionClause: string | null;
  notes: string | null;
  /** Vendor-safe terms without a column of their own, keyed by enquiry name. */
  commercialTermsExtra: Record<string, string | number | boolean | null> | null;
  smlContactName: string | null;
  smlContactMobile: string | null;
  smlContactEmail: string | null;
  status: RfqStatus;
  cancelledAt: string | null;
  cancelReason: string | null;
  createdAt: string;
  updatedAt: string;
  sentAt: string | null;
  /** P6: the channels the RFQ was last dispatched through. */
  channels: MessageChannel[];
  createdBy: { id: string; email: string; fullName: string | null } | null;
}

/** The per-vendor summary the tracking list shows inline. */
export interface RfqListRecipient {
  recipientId: string;
  vendorId: string;
  vendorName: string;
  /** The next move, derived from this vendor's quote threads on the server. */
  threadStatus: ThreadStatus | null;
}

export interface RfqListRow extends Rfq {
  /** Lowest live vendor quote on the RFQ; null until a vendor quotes. */
  /** The awarded total once awarded, else the lowest live price. */
  bestQuote: { total: number; vendorName: string; liveQuotes: number; awarded: boolean } | null;
  /** The newest thing that happened, in words, and whose move it was. */
  lastActivity: { at: string; text: string; by: "vendor" | "sml" | "system" } | null;
  recipientCount: number;
  threadCount: number;
  quotationCount: number;
  quotedCount: number;
  pendingCount: number;
  /** Vendor threads with no offer yet. */
  awaitingVendorFirstQuoteCount: number;
  /** Vendor threads where SML has countered and the vendor has not answered. */
  awaitingVendorCounterCount: number;
  awaitingSmlCount: number;
  /** Vendor offers sitting with SML with no SML counter on that thread yet. */
  awaitingSmlFirstQuoteCount: number;
  /** Vendor answers to an SML counter, sitting with SML. */
  awaitingSmlCounterCount: number;
  /** SML counters the vendor accepted, now waiting for SML's award decision. */
  awaitingSmlAcceptedCount: number;
  recipients: RfqListRecipient[];
}

export interface RfqRecipient {
  recipientId: string;
  vendorId: string;
  vendorName: string;
  vendorOnboardingStatus: string;
  emails: string[];
  whatsappPhones: string[];
  firstViewedAt: string | null;
  candidateSnapshot: unknown;
  /** Crane IDs this vendor was actually sent on this RFQ, from the server snapshot. */
  taggedCraneIds: string[];
  /** When this vendor was last reminded to quote; null if never. */
  lastRemindedAt: string | null;
  /** Invitation email outcome: delivered / failed / unknown (no email attempt, e.g. WhatsApp-only). */
  inviteDelivery: "delivered" | "failed" | "unknown";
  /** SMTP error from the latest failed invitation attempt, when delivery failed. */
  inviteError: string | null;
  vendorResponse?: { status: string; reason: string | null; channel: string; createdAt: string } | null;
  whatsappDelivery?: { status: string; error: string | null; updatedAt: string; toPhone: string } | null;
  /** Latest failed WhatsApp notification per kind (counter, award, rejected, reminder). */
  whatsappNotifications?: WhatsAppFailureNotice[];
}

export interface WhatsAppFailureNotice {
  kind: string;
  label: string;
  error: string | null;
  updatedAt: string;
  toPhone?: string;
}

/** One quote thread on the detail screen; the server owns its status and counts. */
export interface RfqThread {
  threadId: string;
  vendorId: string;
  vendorName: string;
  craneId: string;
  craneSerial: string;
  craneCode: string;
  craneLabel: string;
  status: ThreadStatus;
  closedReason: string | null;
  /** Who put the standing offer on the thread: a counter reads "Countered". */
  latestOfferedBy: "VENDOR" | "SML" | null;
  version: number;
  offerCount: number;
  lastActivityAt: string;
  /** Latest failed proactive WhatsApp notice on this thread (SML detail only). */
  whatsappDelivery?: WhatsAppFailureNotice | null;
}

export interface ReceivedQuotation {
  quotationId: string;
  threadId: string;
  vendorId: string;
  vendorName: string;
  version: number;
  isLatest: boolean;
  /** Who put this offer on the thread: the vendor or SML's counter. */
  offeredBy: "VENDOR" | "SML";
  craneId: string;
  craneDescription: string;
  rentalRate: number;
  rateBasis: string;
  mobilisationCharges: number;
  demobilisationCharges: number;
  taxBasis: string;
  totalQuotedValue: number;
  /** Human-readable working behind the total, as shown to the vendor before submission. */
  calculationNote: string | null;
  availabilityConfirmed: boolean;
  availableFrom: string | null;
  acceptsCommercialTerms: boolean;
  deviationText: string | null;
  remarks: string | null;
  distanceToSiteKm: number | null;
  distanceMethod: DistanceMethod;
  /** Brief 6.9: a straight-line figure must be labelled, not presented as road. */
  distanceApproximate: boolean;
  /**
   * Brief 6.8 advisories, as `{ code, message }` — the same shape the vendor
   * preview and the detail screen return. Not plain strings: `code` is what a
   * caller would branch on.
   */
  warnings: Array<{ code: string; message: string }>;
  /** P6: how this quotation was captured. */
  source: QuoteSource;
  status: string;
  submittedAt: string;
}

export interface RfqDetail extends Rfq {
  recipients: RfqRecipient[];
  threads: RfqThread[];
  attachments: Array<{ id: string; fileName: string; mimeType: string; sizeBytes: number | null }>;
  quotations: ReceivedQuotation[];
}

// --- candidate picker (brief 6.9) ----------------------------------------

/**
 * The two recommendation views on an RFQ.
 *
 * `technical` matches crane type and capacity, nearest first. `distance` keeps
 * the type but drops the tonnage filter, so the nearest cranes show even when
 * they are short on capacity.
 */
export type CandidateMode = "technical" | "distance";

export interface CandidateCrane {
  craneId: string;
  vendorId: string;
  vendorName: string;
  typeOfCraneCode: string;
  typeOfCraneName: string;
  capacityT: number;
  /** Lighter than the RFQ asks for — only reachable in distance mode. */
  belowRequiredCapacity: boolean;
  /** The RFQ's required tonnage, so a below-capacity label can name the gap. */
  requiredCapacityT: number | null;
  make: string;
  model: string;
  /** The crane's equipment / serial registration number. */
  serialRegistrationNo: string;
  craneCode: string;
  yom: number | null;
  currentStatus: string;
  currentLocation: string;
  stateCode: string;
  stateName: string;
  availableFrom: string | null;
  loadChartFileName: string | null;
  /** The crane's own boom and jib lengths, in metres (null when not recorded). */
  mainBoomM: number | null;
  fixedJibM: number | null;
  luffingJibM: number | null;
  windJibM: number | null;
  /** Booked, but released on or before the required start date. */
  availableInTime: boolean;
  locationUnverified: boolean;
  stale: boolean;
  daysSinceUpdate: number;
  /** When the crane's details were last edited (ISO). */
  lastUpdatedAt: string;
  /** When the crane's location (or status / release date) was last updated (ISO). */
  locationUpdatedAt: string;
  distanceKm: number | null;
  distanceMethod: string | null;
  distanceApproximate: boolean;
}

export interface CandidateGroup {
  vendorId: string;
  vendorName: string;
  nearestKm: number | null;
  distanceMethod: string | null;
  distanceApproximate: boolean;
  cranes: CandidateCrane[];
}

export interface CandidateList {
  /** Which ranking produced this list. */
  mode: CandidateMode;
  site: {
    shipToCity: string;
    stateCode: string;
    stateName: string;
    latitude: number | null;
    longitude: number | null;
    locationUnverified: boolean;
  };
  /** False only when no pin, provider geocode, or real city/state anchor exists. */
  distancesAvailable: boolean;
  located: CandidateGroup[];
  unverified: CandidateCrane[];
  capacitySummary: string;
  startDateTbc: boolean;
  notice: string | null;
}

export interface ApprovedVendor {
  id: string;
  name: string;
  email: string;
  users: Array<{ id: string; email: string; fullName: string | null }>;
}

// --- form ------------------------------------------------------------------

/** Strings while editing; `rfqToForm` and `toRfqPayload` are the only conversions. */
export interface RfqForm {
  includedLineFields: RfqLineFieldKey[];
  craneType: string;
  capacityT: string;
  capacityNote: string;
  applicationDescription: string;
  loadDescription: string;
  mainBoomM: string;
  jibLengthM: string;
  startDateTbc: boolean;
  workingDaysPerMonth: string;
  siteLocation: string;
  siteStateCode: string;
  sitePincode: string;
  siteLatitude: string;
  siteLongitude: string;
  requiredStartDate: string;
  durationValue: string;
  durationUnit: DurationUnit;
  configuration: string;
  otCharges: string;
  breakdownTerms: string;
  dieselScope: string;
  workingHoursShift: string;
  craneAgeCriteriaYears: string;
  accommodationConveyance: string;
  paymentTerms: string;
  mobilisationTerms: string;
  supportCrane: string;
  steelMatsGroundPrep: string;
  ehsHrRequirements: string;
  insuranceTerms: string;
  extensionClause: string;
  notes: string;
  smlContactName: string;
  smlContactMobile: string;
  smlContactEmail: string;
}

export const EMPTY_RFQ_FORM: RfqForm = {
  includedLineFields: [],
  craneType: "",
  capacityT: "",
  capacityNote: "",
  applicationDescription: "",
  loadDescription: "",
  mainBoomM: "",
  jibLengthM: "",
  startDateTbc: false,
  workingDaysPerMonth: "",
  siteLocation: "",
  siteStateCode: "",
  sitePincode: "",
  siteLatitude: "",
  siteLongitude: "",
  requiredStartDate: "",
  durationValue: "",
  durationUnit: "DAYS",
  configuration: "",
  otCharges: "",
  breakdownTerms: "",
  dieselScope: "",
  workingHoursShift: "",
  craneAgeCriteriaYears: "",
  accommodationConveyance: "",
  paymentTerms: "",
  mobilisationTerms: "",
  supportCrane: "",
  steelMatsGroundPrep: "",
  ehsHrRequirements: "",
  insuranceTerms: "",
  extensionClause: "",
  notes: "",
  smlContactName: "",
  smlContactMobile: "",
  smlContactEmail: "",
};

/** `date` wants `YYYY-MM-DD`, read in UTC to match the anchor it was stored on. */
function toCalendarDate(iso: string | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  // UTC getters, not local: the stored value is a calendar date, so reading it
  // back in local time would show the previous day west of UTC.
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

export function rfqToForm(rfq: Rfq): RfqForm {
  return {
    includedLineFields: rfq.includedLineFields ?? [],
    craneType: rfq.craneType,
    capacityT: String(rfq.capacityT),
    capacityNote: rfq.capacityNote ?? "",
    applicationDescription: rfq.applicationDescription ?? "",
    loadDescription: rfq.loadDescription ?? "",
    mainBoomM: rfq.mainBoomM === null ? "" : String(rfq.mainBoomM),
    jibLengthM: rfq.jibLengthM === null ? "" : String(rfq.jibLengthM),
    startDateTbc: rfq.startDateTbc,
    workingDaysPerMonth:
      rfq.workingDaysPerMonth === null ? "" : String(rfq.workingDaysPerMonth),
    siteLocation: rfq.siteLocation,
    siteStateCode: rfq.siteStateCode,
    sitePincode: rfq.sitePincode ?? "",
    siteLatitude: rfq.siteLatitude === null ? "" : String(rfq.siteLatitude),
    siteLongitude: rfq.siteLongitude === null ? "" : String(rfq.siteLongitude),
    requiredStartDate: toCalendarDate(rfq.requiredStartDate),
    durationValue: String(rfq.durationValue),
    durationUnit: rfq.durationUnit,
    configuration: rfq.configuration ?? "",
    otCharges: rfq.otCharges ?? "",
    breakdownTerms: rfq.breakdownTerms ?? "",
    dieselScope: rfq.dieselScope ?? "",
    workingHoursShift: rfq.workingHoursShift ?? "",
    craneAgeCriteriaYears:
      rfq.craneAgeCriteriaYears === null ? "" : String(rfq.craneAgeCriteriaYears),
    accommodationConveyance: rfq.accommodationConveyance ?? "",
    paymentTerms: rfq.paymentTerms ?? "",
    mobilisationTerms: rfq.mobilisationTerms ?? "",
    supportCrane: rfq.supportCrane ?? "",
    steelMatsGroundPrep: rfq.steelMatsGroundPrep ?? "",
    ehsHrRequirements: rfq.ehsHrRequirements ?? "",
    insuranceTerms: rfq.insuranceTerms ?? "",
    extensionClause: rfq.extensionClause ?? "",
    notes: rfq.notes ?? "",
    smlContactName: rfq.smlContactName ?? "",
    smlContactMobile: rfq.smlContactMobile ?? "",
    smlContactEmail: rfq.smlContactEmail ?? "",
  };
}

/** Blank optional text is sent as null rather than "", matching the M3 crane form. */
const blankToNull = (value: string) => (value.trim() === "" ? null : value.trim());

function coordinate(value: string): number | null {
  const text = value.trim();
  return text === "" ? null : Number(text);
}

/**
 * `type="date"` yields `YYYY-MM-DD`, a calendar day rather than an instant.
 *
 * It goes out as UTC midnight, which is the anchor the backend stores calendar
 * dates on, because the two are compared against each other: a crane that frees
 * up on the 5th has to satisfy a required start date of the 5th. Sending local
 * midnight instead would put the required date *before* the release date
 * everywhere east of UTC, and the picker would drop a crane that is actually
 * free in time.
 *
 * `new Date("2026-10-05")` already parses as UTC midnight, but that is a quirk of
 * the language spec rather than something the code says, so it is spelled out.
 */
function calendarDate(value: string): Date {
  const [year, month, day] = value.split("-").map(Number);
  if (!year || !month || !day) return new Date(value);
  return new Date(Date.UTC(year, month - 1, day));
}

/** One serialisation for create and edit. Calendar dates go out at UTC midnight. */
function toRfqPayload(form: RfqForm) {
  return {
    includedLineFields: form.includedLineFields,
    craneType: form.craneType,
    capacityT: Number(form.capacityT),
    capacityNote: blankToNull(form.capacityNote),
    applicationDescription: blankToNull(form.applicationDescription),
    loadDescription: blankToNull(form.loadDescription),
    mainBoomM: form.mainBoomM.trim() === "" ? null : Number(form.mainBoomM),
    jibLengthM: form.jibLengthM.trim() === "" ? null : Number(form.jibLengthM),
    startDateTbc: form.startDateTbc,
    workingDaysPerMonth:
      form.workingDaysPerMonth.trim() === "" ? null : Number(form.workingDaysPerMonth),
    siteLocation: form.siteLocation.trim(),
    siteStateCode: form.siteStateCode,
    sitePincode: blankToNull(form.sitePincode),
    siteLatitude: coordinate(form.siteLatitude),
    siteLongitude: coordinate(form.siteLongitude),
    requiredStartDate: calendarDate(form.requiredStartDate).toISOString(),
    durationValue: Number(form.durationValue),
    durationUnit: form.durationUnit,
    configuration: blankToNull(form.configuration),
    otCharges: blankToNull(form.otCharges),
    breakdownTerms: blankToNull(form.breakdownTerms),
    dieselScope: blankToNull(form.dieselScope),
    workingHoursShift: blankToNull(form.workingHoursShift),
    craneAgeCriteriaYears:
      form.craneAgeCriteriaYears.trim() === "" ? null : Number(form.craneAgeCriteriaYears),
    accommodationConveyance: blankToNull(form.accommodationConveyance),
    paymentTerms: blankToNull(form.paymentTerms),
    mobilisationTerms: blankToNull(form.mobilisationTerms),
    supportCrane: blankToNull(form.supportCrane),
    steelMatsGroundPrep: blankToNull(form.steelMatsGroundPrep),
    ehsHrRequirements: blankToNull(form.ehsHrRequirements),
    insuranceTerms: blankToNull(form.insuranceTerms),
    extensionClause: blankToNull(form.extensionClause),
    notes: blankToNull(form.notes),
    smlContactName: blankToNull(form.smlContactName),
    smlContactMobile: blankToNull(form.smlContactMobile),
    smlContactEmail: blankToNull(form.smlContactEmail),
  };
}

// --- calls -----------------------------------------------------------------

export interface ListRfqsFilters {
  status?: RfqStatus;
  search?: string;
}

export function listRfqs(filters: ListRfqsFilters = {}): Promise<{ rfqs: RfqListRow[] }> {
  const params = new URLSearchParams();
  if (filters.status) params.set("status", filters.status);
  if (filters.search) params.set("search", filters.search);
  const query = params.toString();
  return api(`/rfqs${query ? `?${query}` : ""}`);
}

export function getRfq(rfqId: string): Promise<{ rfq: RfqDetail }> {
  return api(`/rfqs/${rfqId}`);
}

export function updateRfq(rfqId: string, form: RfqForm): Promise<{ rfq: Rfq }> {
  return api(`/rfqs/${rfqId}`, { method: "PUT", body: toRfqPayload(form) });
}

export function getCandidates(
  rfqId: string,
  mode: CandidateMode = "technical",
): Promise<{ candidates: CandidateList }> {
  return api(`/rfqs/${rfqId}/candidates?mode=${mode}`);
}

export function listApprovedVendors(search = ""): Promise<{ vendors: ApprovedVendor[] }> {
  const query = search ? `?search=${encodeURIComponent(search)}` : "";
  return api(`/rfqs/approved-vendors${query}`);
}

export interface SendResult {
  /** Vendors whose selected channels all accepted the message on this attempt. */
  sent: number;
  /** Vendors left out because this RFQ had already reached them. */
  skipped?: number;
}

/** A vendor can be reminded once per this many hours on one RFQ (the server enforces it). */
export const REMINDER_COOLDOWN_HOURS = 24;

/** When the vendor can next be reminded, or null when it can be reminded now. */
export function nextReminderAt(lastRemindedAt: string | null, now = Date.now()): Date | null {
  if (!lastRemindedAt) return null;
  const next = new Date(lastRemindedAt).getTime() + REMINDER_COOLDOWN_HOURS * 3_600_000;
  return next > now ? new Date(next) : null;
}

/** Email one vendor a reminder about the cranes it has not quoted on this RFQ. */
export function remindVendor(
  rfqId: string,
  vendorId: string,
): Promise<{
  result: {
    sent: boolean;
    craneIds: string[];
    remindedAt: string;
    whatsapp?: { attempted: boolean; sent: boolean; error: string | null };
  };
}> {
  return api(`/rfqs/${rfqId}/vendors/${vendorId}/remind`, { method: "POST" });
}

export function sendRfq(
  rfqId: string,
  vendorIds: string[],
  channels: MessageChannel[] = ["EMAIL"],
  /** Cranes to tag against the RFQ. Omit (or leave empty) to send untagged. */
  craneIds?: string[],
): Promise<{ result: SendResult }> {
  return api(`/rfqs/${rfqId}/send`, {
    method: "POST",
    body: craneIds && craneIds.length > 0 ? { vendorIds, channels, craneIds } : { vendorIds, channels },
  });
}

export function confirmSitePin(
  rfqId: string,
  siteLatitude: number,
  siteLongitude: number,
): Promise<{ rfq: Rfq }> {
  return api(`/rfqs/${rfqId}/site-pin`, {
    method: "PATCH",
    body: { siteLatitude, siteLongitude },
  });
}

export function cancelRfq(rfqId: string, reason: string): Promise<{ result: { notified: number } }> {
  return api(`/rfqs/${rfqId}/cancel`, { method: "POST", body: { reason } });
}

/**
 * Award (brief 6.7 as revised, M7 + phase B2). Admin only on the backend
 * (`quotation:award`). One enquiry line sources one crane, so the award books
 * the reservation and rejects the RFQ's remaining live quotations. The optional
 * reason is broad remarks for the email, not a channel to negotiate. The
 * reservation window always comes from the RFQ's start and duration.
 */
export function awardQuotation(
  rfqId: string,
  quotationId: string,
  options: { reason?: string; reasonCode?: string } = {},
): Promise<{
  result: {
    awarded: true;
    quotationId: string;
    craneId: string;
    reservationId: string;
    reservationStart: string;
    reservationEnd: string;
    rfqNumber: string;
    rejectedCount: number;
    notifiedAwarded: number;
    notifiedRejected: number;
  };
}> {
  const body: Record<string, unknown> = {};
  if (options.reason?.trim()) body.reason = options.reason.trim();
  if (options.reasonCode?.trim()) body.reasonCode = options.reasonCode.trim();
  return api(`/rfqs/${rfqId}/quotations/${quotationId}/award`, {
    method: "POST",
    body,
  });
}

/**
 * Formats a distance the way brief 6.9 requires it to be read.
 *
 * An approximation is labelled inline rather than left for the reader to infer
 * from a smaller number, because a straight-line figure and a road figure for
 * the same pair are not comparable and look like they are.
 */
export function formatDistance(
  km: number | null,
  approximate: boolean,
): string {
  if (km === null) return "—";
  const rounded = km >= 100 ? Math.round(km) : Math.round(km * 10) / 10;
  return approximate ? `${rounded} km (straight-line approx.)` : `${rounded} km`;
}



export interface RfqAuditEvent {
  id: string;
  at: string;
  entity: "rfq" | "quotation" | string;
  action: string;
  actor: string | null;
  actorRole: string | null;
  onBehalfOfVendor: boolean;
  vendorId: string | null;
  quotationVersion: number | null;
  oldValue: Record<string, unknown> | null;
  newValue: Record<string, unknown> | null;
}

export function getRfqAudit(
  rfqId: string,
): Promise<{ events: RfqAuditEvent[]; vendorNames: Record<string, string> }> {
  return api(`/rfqs/${rfqId}/audit`);
}
