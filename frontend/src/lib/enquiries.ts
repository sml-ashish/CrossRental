import { api, apiUpload, getStoredToken } from "@/lib/api";
import { formatDate as formatSharedDate } from "@/lib/format";

/**
 * Client for the native enquiry endpoints (P1).
 *
 * An enquiry holds the ship-to city, the state and the crane requirement.
 * Customer details, the site pin and the terms a vendor is asked to price live
 * on the RFQ, where they can be chosen per invitation. `createRfqFromLine` takes
 * the optional line fields the user ticked, and the backend
 * copies only that subset.
 */

export type EnquiryOverallStatus =
  | "RECEIVED_PENDING_SOURCING"
  | "PARTIALLY_QUOTED"
  | "PARTIALLY_FINALISED"
  | "FULLY_FINALISED"
  | "LOST";

export type EnquiryLineTrailStatus =
  | "NEW"
  | "AVAILABILITY_CHECK"
  | "VENDOR_SHORTLISTED"
  | "RFQ_SENT"
  | "AWAITING_QUOTES"
  | "QUOTES_RECEIVED"
  | "UNDER_EVALUATION"
  | "VENDOR_FINALISED"
  | "BOOKED"
  | "CLOSED"
  | "FULFILLED_INTERNALLY"
  | "CANCELLED";

/** Kept for the RFQ match helpers. */
export type DurationUnit = "DAYS" | "MONTHS";

export const ENQUIRY_STATUS_LABELS: Record<EnquiryOverallStatus, string> = {
  RECEIVED_PENDING_SOURCING: "Sourcing pending",
  PARTIALLY_QUOTED: "Partially quoted",
  PARTIALLY_FINALISED: "Partially finalised",
  FULLY_FINALISED: "Fully finalised",
  LOST: "Lost",
};

/**
 * The only line statuses a user ever sees.
 *
 * The database keeps the finer trail for audit, but no screen prints it. Every
 * trail value folds into one of these five words; `Booked` is the last step in
 * the progression and `Cancelled` is a terminal outcome off that progression.
 */
export type EnquiryLineStatus =
  | "Sourcing pending"
  | "RFQ sent"
  | "Quotes received"
  | "Booked"
  | "Cancelled";

/** The four progress steps, in order. Cancelled is not a step on this track. */
export const LINE_STEPS: readonly EnquiryLineStatus[] = [
  "Sourcing pending",
  "RFQ sent",
  "Quotes received",
  "Booked",
];

/** All visible statuses, in display order (reports, filters, charts). */
export const LINE_STATUS_ORDER: readonly EnquiryLineStatus[] = [...LINE_STEPS, "Cancelled"];

export type LineStatusTone = "neutral" | "violet" | "blue" | "amber" | "emerald" | "red" | "muted";

export const LINE_STATUS_TONES: Record<EnquiryLineStatus, LineStatusTone> = {
  "Sourcing pending": "violet",
  "RFQ sent": "blue",
  "Quotes received": "amber",
  Booked: "emerald",
  Cancelled: "red",
};

const LINE_STATUS_DOT_CLASSES: Record<EnquiryLineStatus, string> = {
  "Sourcing pending": "bg-violet-500",
  "RFQ sent": "bg-blue-500",
  "Quotes received": "bg-amber-500",
  Booked: "bg-emerald-500",
  Cancelled: "bg-red-500",
};

export function lineStatusDot(status: EnquiryLineStatus): string {
  return LINE_STATUS_DOT_CLASSES[status];
}

/** Enough of a line to decide its status; RFQ picker rows have no quote count. */
export interface LineStatusInput {
  trailStatus: EnquiryLineTrailStatus;
  quoteCount?: number | null;
}

/**
 * Fold one internal trail value into the public vocabulary.
 *
 * `CLOSED` and `FULFILLED_INTERNALLY` are completed work, so they read Booked.
 * A quote can arrive before the trail catches up, so any quoted line that is
 * still in sourcing reads Quotes received — the label and the action agree.
 */
export function lineStatusFromTrail(
  status: EnquiryLineTrailStatus,
  quoteCount = 0,
): EnquiryLineStatus {
  switch (status) {
    case "CANCELLED":
      return "Cancelled";
    case "CLOSED":
    case "FULFILLED_INTERNALLY":
    case "VENDOR_FINALISED":
    case "BOOKED":
      return "Booked";
    case "QUOTES_RECEIVED":
    case "UNDER_EVALUATION":
      return "Quotes received";
    case "RFQ_SENT":
    case "AWAITING_QUOTES":
      return "RFQ sent";
    default:
      return quoteCount > 0 ? "Quotes received" : "Sourcing pending";
  }
}

/** The same fold for report rows, whose status arrives as a plain string. */
export function lineStatusFromValue(value: string, quoteCount = 0): EnquiryLineStatus | null {
  if (!value) return null;
  if ((LINE_STATUS_ORDER as readonly string[]).includes(value)) {
    return value as EnquiryLineStatus;
  }
  return lineStatusFromTrail(value as EnquiryLineTrailStatus, quoteCount);
}

export function lineStatusOf(line: LineStatusInput): EnquiryLineStatus {
  return lineStatusFromTrail(line.trailStatus, line.quoteCount ?? 0);
}

export interface EnquiryLine {
  id: string;
  enquiryId: string;
  lineNo: number;
  craneTypeCode: string | null;
  craneTypeName: string | null;
  craneModel: string | null;
  uom: string | null;
  capacityT: number | null;
  applicationDescription: string | null;
  liftLoadT: number | null;
  liftHeightM: number | null;
  craneConfiguration: string | null;
  requiredStartDate: string | null;
  durationValue: number | null;
  durationUnit: DurationUnit | null;
  trailStatus: EnquiryLineTrailStatus;
  closureStatus: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  /** The latest RFQ raised from this line, if any. */
  rfqId?: string | null;
  rfqNumber?: string | null;
  /** Quotes received across this line's RFQs. */
  quoteCount?: number;
}

export interface EnquirySummary {
  total: number;
  byStage: Partial<Record<EnquiryLineTrailStatus, number>>;
  pendingSourcing: number;
  rfqSent: number;
  quotesReceived: number;
  finalised: number;
  closed: number;
}

export interface Enquiry {
  id: string;
  enquiryNo: string;
  enquiryDate: string;
  shipToCity: string;
  siteStateCode: string;
  siteStateName: string | null;
  overallStatus: EnquiryOverallStatus;
  /**
   * The terms and scopes the header shares across every line of the enquiry
   * (moved up from the line items on 2026-12-22).
   */
  workingDaysPerMonth: number | null;
  otCharges: string | null;
  breakdownTerms: string | null;
  dieselScope: string | null;
  workingHoursPerDay: string | null;
  shift: string | null;
  workingHoursShift: string | null;
  supportCraneScope: string | null;
  steelMatsGroundPrepScope: string | null;
  ehsHrCompliance: string | null;
  insuranceTerms: string | null;
  craneAgeCriteriaYears: number | null;
  additionalManpowerScope: string | null;
  rowScope: string | null;
  specialRemarks: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface EnquiryDetail extends Enquiry {
  lines: EnquiryLine[];
  summary: EnquirySummary;
}

/**
 * The enquiry screen's KPI buckets. They are mutually exclusive and computed by
 * the server, so the cards and the rows can never disagree.
 */
export type EnquiryBucket = "pending" | "awaiting" | "quotes" | "finalised" | "lost";

export interface EnquiryListRow extends Enquiry {
  lineCount: number;
  /** One line is one crane to source. */
  craneCount: number;
  sourcedCranes: number;
  sourcedLineCount: number;
  sourcedPercent: number;
  rfqCount: number;
  quoteCount: number;
  /** The soonest required start among live lines, including sourced ones. */
  startDate: string | null;
  /** The soonest start among lines that still need sourcing; drives warnings. */
  nextUnsourcedStart: string | null;
  bucket: EnquiryBucket;
  /**
   * The enquiry has no project column; this is the first line's application
   * description, which is the closest honest stand-in.
   */
  project: string | null;
  summary: EnquirySummary;
  /** Live lines grouped by crane type and capacity, largest group first. */
  requirement?: Array<{ craneTypeName: string | null; capacityT: number | null; count: number }>;
  /** Who raised the enquiry; null for imported or orphaned rows. */
  raisedBy?: { id: string; name: string } | null;
  /** The newest meaningful audit event on the enquiry, its lines, RFQs or quotes. */
  lastActivity?: {
    at: string;
    entity: string;
    action: string;
    actorName: string | null;
    actorRole: string | null;
  } | null;
}

/** The KPI numbers. Unfiltered: a KPI that moves with a filter is a filter. */
export interface EnquirySummaryCounts {
  total: number;
  active: number;
  pendingSourcing: number;
  awaitingQuotes: number;
  quotesIn: number;
  finalised: number;
  lost: number;
  raisedToday: number;
  /** Per-card delta: how many of each bucket arrived today. */
  raisedTodayByBucket: Record<EnquiryBucket, number>;
  /**
   * Exact counts for the five stored overall statuses. The bucket figures above
   * answer "what needs doing"; these answer "where is every enquiry?".
   */
  byStatus: Record<EnquiryOverallStatus, number>;
  /** The same status split, limited to enquiries raised today. */
  raisedTodayByStatus: Record<EnquiryOverallStatus, number>;
}

// --- line detail -----------------------------------------------------------

/**
 * One line on its own. This is what the line editor and the comparison screen
 * need; it replaced the old sourcing-workspace payload, which bundled
 * recommendations and quote history the rest of the app never asked for.
 */
export interface LineDetail {
  line: EnquiryLine;
}

// --- form shapes -----------------------------------------------------------

/** Header strings while editing. */
export interface EnquiryForm {
  enquiryDate: string;
  shipToCity: string;
  siteStateCode: string;
  /** The terms and scopes shared by every line of the enquiry. */
  workingDaysPerMonth: string;
  otCharges: string;
  breakdownTerms: string;
  dieselScope: string;
  workingHoursPerDay: string;
  shift: string;
  workingHoursShift: string;
  supportCraneScope: string;
  steelMatsGroundPrepScope: string;
  ehsHrCompliance: string;
  insuranceTerms: string;
  craneAgeCriteriaYears: string;
  additionalManpowerScope: string;
  rowScope: string;
  specialRemarks: string;
}

/** Shift options for the enquiry header's Shift dropdown. */
export const ENQUIRY_SHIFT_OPTIONS = [
  "Single Shift (12 Hrs)",
  "Double Shift (24Hrs)",
  "8 Hours Shift",
  "9 Hours Shift",
  "10 Hours Shift",
] as const;

/** SML / Client / SMME options for the supply-manpower and support-crane scope dropdowns. */
export const ENQUIRY_SCOPE_OPTIONS = ["SML", "Client", "SMME"] as const;

export interface EnquiryLineForm {
  craneTypeCode: string;
  craneModel: string;
  uom: string;
  capacityT: string;
  applicationDescription: string;
  liftLoadT: string;
  liftHeightM: string;
  craneConfiguration: string;
  requiredStartDate: string;
  durationValue: string;
  durationUnit: DurationUnit;
}

export const EMPTY_ENQUIRY_FORM: EnquiryForm = {
  enquiryDate: "",
  shipToCity: "",
  siteStateCode: "",
  workingDaysPerMonth: "",
  otCharges: "",
  breakdownTerms: "",
  dieselScope: "",
  workingHoursPerDay: "",
  shift: "",
  workingHoursShift: "",
  supportCraneScope: "",
  steelMatsGroundPrepScope: "",
  ehsHrCompliance: "",
  insuranceTerms: "",
  craneAgeCriteriaYears: "",
  additionalManpowerScope: "",
  rowScope: "",
  specialRemarks: "",
};

export function emptyLine(): EnquiryLineForm {
  return {
    craneTypeCode: "",
    craneModel: "",
    uom: "",
    capacityT: "",
    applicationDescription: "",
    liftLoadT: "",
    liftHeightM: "",
    craneConfiguration: "",
    requiredStartDate: "",
    durationValue: "",
    durationUnit: "DAYS",
  };
}

export function lineToForm(line: EnquiryLine): EnquiryLineForm {
  const text = (v: string | null) => v ?? "";
  const numberish = (v: number | null) => (v === null ? "" : String(v));
  return {
    craneTypeCode: text(line.craneTypeCode),
    craneModel: text(line.craneModel),
    uom: text(line.uom),
    capacityT: numberish(line.capacityT),
    applicationDescription: text(line.applicationDescription),
    liftLoadT: numberish(line.liftLoadT),
    liftHeightM: numberish(line.liftHeightM),
    craneConfiguration: text(line.craneConfiguration),
    requiredStartDate: line.requiredStartDate ? line.requiredStartDate.slice(0, 10) : "",
    durationValue: numberish(line.durationValue),
    durationUnit: line.durationUnit ?? "DAYS",
  };
}

const blankToNull = (value: string) => (value.trim() === "" ? null : value.trim());
const numberOrNull = (value: string) =>
  value.trim() === "" ? null : Number(value);

function calendarDate(value: string): string | null {
  if (value.trim() === "") return null;
  const [year, month, day] = value.split("-").map(Number);
  if (!year || !month || !day) return new Date(value).toISOString();
  return new Date(Date.UTC(year, month - 1, day)).toISOString();
}

function toLinePayload(form: EnquiryLineForm) {
  return {
    craneTypeCode: form.craneTypeCode,
    craneModel: blankToNull(form.craneModel),
    uom: blankToNull(form.uom),
    capacityT: Number(form.capacityT),
    applicationDescription: blankToNull(form.applicationDescription),
    liftLoadT: numberOrNull(form.liftLoadT),
    liftHeightM: numberOrNull(form.liftHeightM),
    craneConfiguration: blankToNull(form.craneConfiguration),
    requiredStartDate: calendarDate(form.requiredStartDate),
    durationValue: numberOrNull(form.durationValue),
    durationUnit: form.durationUnit,
  };
}

function toHeaderPayload(form: EnquiryForm) {
  return {
    enquiryDate: form.enquiryDate ? calendarDate(form.enquiryDate) : undefined,
    shipToCity: form.shipToCity.trim(),
    siteStateCode: form.siteStateCode,
    // The terms and scopes are header-level: one set per enquiry.
    workingDaysPerMonth: numberOrNull(form.workingDaysPerMonth),
    otCharges: blankToNull(form.otCharges),
    breakdownTerms: blankToNull(form.breakdownTerms),
    dieselScope: blankToNull(form.dieselScope),
    workingHoursPerDay: blankToNull(form.workingHoursPerDay),
    shift: blankToNull(form.shift),
    workingHoursShift: blankToNull(form.workingHoursShift),
    supportCraneScope: blankToNull(form.supportCraneScope),
    steelMatsGroundPrepScope: blankToNull(form.steelMatsGroundPrepScope),
    ehsHrCompliance: blankToNull(form.ehsHrCompliance),
    insuranceTerms: blankToNull(form.insuranceTerms),
    craneAgeCriteriaYears: numberOrNull(form.craneAgeCriteriaYears),
    additionalManpowerScope: blankToNull(form.additionalManpowerScope),
    rowScope: blankToNull(form.rowScope),
    specialRemarks: blankToNull(form.specialRemarks),
  };
}

export function enquiryToForm(enquiry: Enquiry): EnquiryForm {
  const text = (v: string | null) => v ?? "";
  const numberish = (v: number | null) => (v === null ? "" : String(v));
  return {
    enquiryDate: enquiry.enquiryDate ? enquiry.enquiryDate.slice(0, 10) : "",
    shipToCity: enquiry.shipToCity,
    siteStateCode: enquiry.siteStateCode,
    workingDaysPerMonth: numberish(enquiry.workingDaysPerMonth),
    otCharges: text(enquiry.otCharges),
    breakdownTerms: text(enquiry.breakdownTerms),
    dieselScope: text(enquiry.dieselScope),
    workingHoursPerDay: text(enquiry.workingHoursPerDay),
    shift: text(enquiry.shift),
    workingHoursShift: text(enquiry.workingHoursShift),
    supportCraneScope: text(enquiry.supportCraneScope),
    steelMatsGroundPrepScope: text(enquiry.steelMatsGroundPrepScope),
    ehsHrCompliance: text(enquiry.ehsHrCompliance),
    insuranceTerms: text(enquiry.insuranceTerms),
    craneAgeCriteriaYears: numberish(enquiry.craneAgeCriteriaYears),
    additionalManpowerScope: text(enquiry.additionalManpowerScope),
    rowScope: text(enquiry.rowScope),
    specialRemarks: text(enquiry.specialRemarks),
  };
}

// --- calls -----------------------------------------------------------------

export interface ListEnquiriesFilters {
  status?: EnquiryOverallStatus;
  search?: string;
  stateCode?: string;
  /** Inclusive logged-date range, sent as YYYY-MM-DD. */
  from?: string;
  to?: string;
  sort?: EnquirySort;
}

/** Newest first, soonest unsourced start, or least progress first. */
export type EnquirySort = "newest" | "startDate" | "progress";

export function listEnquiries(
  filters: ListEnquiriesFilters = {},
): Promise<{ enquiries: EnquiryListRow[] }> {
  const params = new URLSearchParams();
  if (filters.status) params.set("status", filters.status);
  if (filters.search) params.set("search", filters.search);
  if (filters.stateCode) params.set("stateCode", filters.stateCode);
  if (filters.from) params.set("from", filters.from);
  if (filters.to) params.set("to", filters.to);
  if (filters.sort && filters.sort !== "newest") params.set("sort", filters.sort);
  const query = params.toString();
  return api(`/enquiries${query ? `?${query}` : ""}`);
}

export function getEnquirySummary(): Promise<{ summary: EnquirySummaryCounts }> {
  return api("/enquiries/summary");
}

/**
 * A line an RFQ can be raised against. The RFQ creation screen is line-driven,
 * so this is the picker's row rather than the full line.
 */
export interface RaisableLine {
  id: string;
  enquiryId: string;
  enquiryNo: string;
  lineNo: number;
  craneTypeCode: string | null;
  craneTypeName: string | null;
  capacityT: number | null;
  requiredStartDate: string | null;
  startDateTbc: boolean;
  /** Hire length, for the requirement summary. */
  durationValue: number | null;
  durationUnit: DurationUnit | null;
  shipToCity: string;
  siteStateName: string | null;
  trailStatus: EnquiryLineTrailStatus;
  /** How many RFQs this line already carries, so a re-tender is visible. */
  rfqCount: number;
  /**
   * Cranes in the line's latest stored recommendation (Find cranes scope only),
   * split into those meeting the line's tonnage and those below it.
   * Null when the line has never been evaluated.
   */
  match: { meet: number; below: number } | null;
}

export type RaisableLineScope = "raise" | "discovery";

/**
 * `raise` is the RFQ creation picker; `discovery` also returns ongoing lines
 * that already carry an RFQ so Find cranes can work on partly sourced work.
 */
export function listRaisableLines(
  search = "",
  scope: RaisableLineScope = "raise",
): Promise<{ lines: RaisableLine[] }> {
  const params = new URLSearchParams();
  if (search) params.set("search", search);
  if (scope === "discovery") params.set("scope", scope);
  const query = params.toString();
  return api(`/enquiries/lines${query ? `?${query}` : ""}`);
}

export function getEnquiry(enquiryId: string): Promise<{ enquiry: EnquiryDetail }> {
  return api(`/enquiries/${enquiryId}`);
}

export function createEnquiry(
  form: EnquiryForm,
  lines: EnquiryLineForm[],
): Promise<{ enquiry: EnquiryDetail }> {
  return api("/enquiries", {
    method: "POST",
    body: { ...toHeaderPayload(form), lines: lines.map(toLinePayload) },
  });
}

export function updateEnquiry(
  enquiryId: string,
  form: EnquiryForm,
): Promise<{ enquiry: EnquiryDetail }> {
  return api(`/enquiries/${enquiryId}`, { method: "PUT", body: toHeaderPayload(form) });
}

export function addLine(
  enquiryId: string,
  form: EnquiryLineForm,
): Promise<{ line: EnquiryLine }> {
  return api(`/enquiries/${enquiryId}/lines`, {
    method: "POST",
    body: toLinePayload(form),
  });
}

export function updateLine(
  lineId: string,
  form: EnquiryLineForm,
): Promise<{ line: EnquiryLine }> {
  return api(`/enquiries/lines/${lineId}`, {
    method: "PUT",
    body: toLinePayload(form),
  });
}

export function cancelLine(lineId: string, reason: string): Promise<{ line: EnquiryLine }> {
  return api(`/enquiries/lines/${lineId}/cancel`, { method: "POST", body: { reason } });
}

/**
 * Lose the whole enquiry. The server cancels its lines and RFQs and rejects its
 * open quotes; the client only sends the mandatory reason.
 */
export function markEnquiryLost(
  enquiryId: string,
  reason: string,
): Promise<{
  result: {
    status: EnquiryOverallStatus;
    cancelledLines: number;
    cancelledRfqs: number;
    closedQuotations: number;
    notified: number;
  };
}> {
  return api(`/enquiries/${enquiryId}/mark-lost`, { method: "POST", body: { reason } });
}

/** Every user-facing word for the explicit "lose this enquiry" action. */
export const ENQUIRY_LOST_ACTION = {
  button: "Mark as lost",
  title: "Mark enquiry as lost",
  description:
    "Every line, RFQ and quotation on this enquiry will be cancelled or closed. The reason is kept in the sourcing history. This cannot be undone.",
  reasonLabel: "Why is this enquiry being lost?",
  confirm: "Mark as lost",
  keep: "Keep enquiry",
} as const;

/** `asked` = awaiting the vendor's quote; `closed` = ended without a quote. */
export type LineCraneRfqState = "asked" | "quoted" | "awarded" | "closed";

/** What the line's live RFQ already covers (one RFQ per line). */
export interface LineRfqCoverage {
  rfq: { id: string; rfqNumber: string; status: "DRAFT" | "OPEN" | "AWARDED" | "CANCELLED" } | null;
  recipients: Array<{ vendorId: string; taggedCraneIds: string[]; lastRemindedAt: string | null }>;
  cranes: Array<{
    craneId: string;
    vendorId: string;
    serialRegistrationNo: string;
    craneCode: string;
    state: LineCraneRfqState;
  }>;
}

export function getLineRfqCoverage(lineId: string): Promise<{ coverage: LineRfqCoverage }> {
  return api(`/enquiries/lines/${lineId}/rfq-coverage`);
}

/**
 * Raise an RFQ from a line. `includeFields` is the sales user's field picker;
 * omitting it keeps the server's copy-everything behaviour for older callers.
 */
export function createRfqFromLine(
  lineId: string,
  includeFields?: readonly string[],
  remark?: string,
): Promise<{ rfq: { id: string; rfqNumber: string; enquiryLineId: string } }> {
  return api(`/enquiries/lines/${lineId}/rfq`, {
    method: "POST",
    body: {
      ...(includeFields ? { includeFields: [...includeFields] } : {}),
      ...(remark?.trim() ? { remark: remark.trim() } : {}),
    },
  });
}

export function getLine(lineId: string): Promise<LineDetail> {
  return api(`/enquiries/lines/${lineId}`);
}

export function formatDate(value: string | null): string {
  return formatSharedDate(value);
}

// --- bulk upload (sales and admin) ----------------------------------------

/**
 * The `.xlsx` import for enquiries.
 *
 * Preview and import run the same server-side parse and validation, so the
 * preview cannot promise an enquiry the import will refuse. `Enquiry ref` groups
 * rows into one enquiry with several lines; a blank ref makes each row its own.
 */
export interface BulkEnquiryRowResult {
  /** Excel row number, so the report can point at the line to fix. */
  row: number;
  ref: string | null;
  shipToCity: string | null;
  /** `valid` is what `imported` would become — the dry-run wording. */
  status: "imported" | "valid" | "failed";
  message: string | null;
  warnings: string[];
}

export interface BulkEnquiryResult {
  dryRun: boolean;
  summary: {
    total: number;
    /** Rows that would import in a dry run; 0 once the import has run. */
    valid: number;
    /** Rows written, one per enquiry line. */
    imported: number;
    failed: number;
    /** Enquiries created, or that would be created in a dry run. */
    enquiries: number;
  };
  rows: BulkEnquiryRowResult[];
}

/** Validates the sheet and returns the per-row report without writing anything. */
export function previewBulkEnquiries(file: File): Promise<BulkEnquiryResult> {
  return apiUpload(`/enquiries/bulk?dryRun=true`, file, { method: "POST" });
}

/** Writes the valid rows, creating one enquiry per group. */
export function importBulkEnquiries(file: File): Promise<BulkEnquiryResult> {
  return apiUpload(`/enquiries/bulk?dryRun=false`, file, { method: "POST" });
}

/**
 * Downloads the import template through the authenticated API.
 *
 * Same object-URL dance as the crane template: a plain link would arrive without
 * the bearer token.
 */
export async function downloadBulkEnquiryTemplate(): Promise<void> {
  const base = import.meta.env.VITE_API_BASE_URL ?? "/api";
  const response = await fetch(`${base}/enquiries/bulk/template`, {
    headers: { Authorization: `Bearer ${getStoredToken() ?? ""}` },
  });
  if (!response.ok) throw new Error("The template could not be downloaded.");

  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "crossrentel-enquiry-upload.xlsx";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

// --- bulk add lines to one enquiry ----------------------------------------

/**
 * Appending lines to an enquiry that already exists.
 *
 * The target is the enquiry in the URL, not a column in the sheet, so a row
 * cannot land on a different enquiry than the screen it was uploaded from. The
 * header columns are ignored on this path: customer, site, state and date come
 * from the enquiry.
 */
export interface BulkLineRowResult {
  /** Excel row number, so the report can point at the line to fix. */
  row: number;
  /** The line number the row got, or would get in a dry run. */
  lineNo: number | null;
  /** `valid` is what `imported` would become — the dry-run wording. */
  status: "imported" | "valid" | "failed";
  message: string | null;
  warnings: string[];
}

export interface BulkLineResult {
  dryRun: boolean;
  /** The enquiry the lines were (or would be) added to. */
  enquiryNo: string;
  summary: {
    total: number;
    /** Rows that would import in a dry run; 0 once the import has run. */
    valid: number;
    imported: number;
    failed: number;
  };
  rows: BulkLineRowResult[];
}

/** Validates the sheet and returns the per-row report without writing anything. */
export function previewBulkLines(
  enquiryId: string,
  file: File,
): Promise<BulkLineResult> {
  return apiUpload(`/enquiries/${enquiryId}/lines/bulk?dryRun=true`, file, {
    method: "POST",
  });
}

/** Appends the valid rows to the enquiry, one line per row. */
export function importBulkLines(
  enquiryId: string,
  file: File,
): Promise<BulkLineResult> {
  return apiUpload(`/enquiries/${enquiryId}/lines/bulk?dryRun=false`, file, {
    method: "POST",
  });
}
