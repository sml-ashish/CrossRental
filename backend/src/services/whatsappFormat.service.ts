import { CRANE_STATUS_LABELS } from "../lib/craneStatus";
import { formatDate, formatDateTime, formatInr } from "../lib/emailFormat";
import type { RfqLineFieldKey } from "../validation/enquiryFields";

/** Portal wording for a crane status instead of the raw database enum. */
export function craneStatusLabel(status: string | null | undefined): string {
  const key = String(status ?? "");
  return CRANE_STATUS_LABELS[key as keyof typeof CRANE_STATUS_LABELS] ?? key;
}

/** "Pune, Maharashtra" — city/area plus the full state name, never a bare code. */
export function craneLocationLabel(
  currentLocation?: string | null,
  stateCode?: string | null,
  stateName?: string | null,
): string {
  const city = String(currentLocation ?? "").trim();
  const state = String(stateName ?? stateCode ?? "").trim();
  return [city, state].filter(Boolean).join(", ");
}

/** Portal's crane type label: the reference name, never a bare reference code. */
export function craneTypeLabel(code?: string | null, name?: string | null): string {
  const label = String(name || code || "").replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
  return label || "Crane";
}

export interface FormattableCrane {
  craneCode?: string | null;
  make: string;
  model: string;
  capacityT: unknown;
  currentStatus: string;
  currentLocation?: string | null;
  stateCode?: string | null;
  state?: { name: string } | null;
  typeOfCraneCode?: string | null;
  typeOfCrane?: { name: string } | null;
  loadChartFileRef?: string | null;
  loadChartFileName?: string | null;
}

function capacityLabel(capacityT: unknown): string {
  const value = Number(capacityT);
  return Number.isFinite(value) ? `${value}T` : "";
}

export function hasLoadChart(crane: Pick<FormattableCrane, "loadChartFileRef" | "loadChartFileName">): boolean {
  return Boolean(crane.loadChartFileRef || crane.loadChartFileName);
}

/**
 * "My cranes" list row: make model, capacity, portal status label, location.
 * Title fits WhatsApp's 24-char list-row limit; description fits 72 chars.
 */
export function formatMyCraneRow(crane: FormattableCrane, index: number): {
  title: string;
  description: string;
  textLine: string;
} {
  const name = `${crane.make} ${crane.model}`.trim();
  const capacity = capacityLabel(crane.capacityT);
  const status = craneStatusLabel(crane.currentStatus);
  const location = craneLocationLabel(crane.currentLocation, crane.stateCode, crane.state?.name);
  const description = [capacity, status, location].filter(Boolean).join(" · ");
  return {
    title: name.slice(0, 24),
    description: description.slice(0, 72),
    textLine: `${index}. ${[name, capacity, status, location].filter(Boolean).join(" · ")}`,
  };
}

/**
 * Quote picker row (Flow dropdown and chat list): crane code with ★ for tagged
 * cranes, and make/model + capacity + friendly status + "Chart missing" flag.
 */
export function formatQuoteCraneRow(
  crane: FormattableCrane,
  opts: { tagged?: boolean; maxTitle?: number; maxDescription?: number } = {},
): { title: string; description: string } {
  const maxTitle = opts.maxTitle ?? 24;
  const maxDescription = opts.maxDescription ?? 72;
  const base = String(crane.craneCode ?? `${crane.make} ${crane.model}`).trim();
  const title = `${opts.tagged ? "★ " : ""}${base}`.slice(0, maxTitle);
  const description = [
    `${crane.make} ${crane.model}`.trim(),
    capacityLabel(crane.capacityT),
    craneStatusLabel(crane.currentStatus),
    ...(hasLoadChart(crane) ? [] : ["Chart missing"]),
  ]
    .filter(Boolean)
    .join(" · ");
  return {
    title,
    description: description.slice(0, maxDescription),
  };
}

// ---------------------------------------------------------------------------
// RFQ list rows and requirement details
// ---------------------------------------------------------------------------

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MAX_RFQ_DETAILS_CHARS = 3600; // Meta's interactive body limit is 4096; leave room for the action hint.

/** The vendor-visible RFQ fields shown in the list and the requirement step. */
export const WHATSAPP_RFQ_SELECT = {
  id: true,
  rfqNumber: true,
  status: true,
  craneType: true,
  craneTypeRef: { select: { name: true } },
  capacityT: true,
  siteLocation: true,
  siteStateCode: true,
  siteState: { select: { name: true } },
  sitePincode: true,
  requiredStartDate: true,
  startDateTbc: true,
  durationValue: true,
  durationUnit: true,
  includedLineFields: true,
  applicationDescription: true,
  loadDescription: true,
  capacityNote: true,
  configuration: true,
  liftLoadT: true,
  liftHeightM: true,
  workingDaysPerMonth: true,
  otCharges: true,
  breakdownTerms: true,
  dieselScope: true,
  workingHoursShift: true,
  craneAgeCriteriaYears: true,
  supportCrane: true,
  steelMatsGroundPrep: true,
  ehsHrRequirements: true,
  insuranceTerms: true,
  paymentTerms: true,
  mobilisationTerms: true,
  notes: true,
  commercialTermsExtra: true,
  smlContactName: true,
  smlContactMobile: true,
} as const;

export interface FormattableRfq {
  rfqNumber: string;
  status?: string;
  craneType: string;
  craneTypeRef?: { name: string } | null;
  capacityT: unknown;
  siteLocation?: string | null;
  siteStateCode?: string | null;
  siteState?: { name: string } | null;
  sitePincode?: string | null;
  requiredStartDate?: Date | string | null;
  startDateTbc?: boolean | null;
  durationValue: unknown;
  durationUnit: string;
  includedLineFields?: string[] | null;
  applicationDescription?: string | null;
  loadDescription?: string | null;
  capacityNote?: string | null;
  configuration?: string | null;
  liftLoadT?: unknown;
  liftHeightM?: unknown;
  workingDaysPerMonth?: number | null;
  otCharges?: string | null;
  breakdownTerms?: string | null;
  dieselScope?: string | null;
  workingHoursShift?: string | null;
  craneAgeCriteriaYears?: number | null;
  supportCrane?: string | null;
  steelMatsGroundPrep?: string | null;
  ehsHrRequirements?: string | null;
  insuranceTerms?: string | null;
  paymentTerms?: string | null;
  mobilisationTerms?: string | null;
  notes?: string | null;
  commercialTermsExtra?: unknown;
  smlContactName?: string | null;
  smlContactMobile?: string | null;
}

function cleanText(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const text = String(value).replace(/\s+/g, " ").trim();
  return text === "" ? null : text;
}

function decimalText(value: unknown, suffix = ""): string | null {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  return `${Number(number.toFixed(2))}${suffix}`;
}

function titleCase(value: string): string {
  return value.replace(/[A-Za-z][A-Za-z'’-]*/g, (word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase());
}

function friendlyDate(value: unknown, withYear: boolean): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(date.getTime())) return null;
  const day = date.getUTCDate();
  const month = MONTHS[date.getUTCMonth()] ?? "";
  return withYear ? `${day} ${month} ${date.getUTCFullYear()}` : `${day} ${month}`;
}

/** "Pune, Maharashtra": title-cased site and state name, without repeating either. */
export function rfqSiteLabel(rfq: FormattableRfq): string {
  const city = titleCase(String(rfq.siteLocation ?? "").split(",")[0]?.trim() ?? "");
  const rawState = cleanText(rfq.siteState?.name ?? rfq.siteStateCode) ?? "";
  const state = /^[A-Z]{2}$/.test(rawState) ? rawState : titleCase(rawState);
  const key = (value: string) => value.toLowerCase().replace(/[^a-z]/g, "");
  if (!city) return state;
  if (!state || key(city).endsWith(key(state))) return city;
  return `${city}, ${state}`;
}

function rfqDurationLabel(rfq: FormattableRfq): string | null {
  const value = decimalText(rfq.durationValue);
  if (!value) return null;
  const unit = rfq.durationUnit === "MONTHS" ? "month" : "day";
  return `${value} ${unit}${value === "1" ? "" : "s"}`;
}

function rfqCraneTypeLabel(rfq: FormattableRfq): string {
  return craneTypeLabel(rfq.craneType, rfq.craneTypeRef?.name);
}

/**
 * RFQ list row: crane type and capacity, site, start date and duration.
 * Title fits WhatsApp's 24-char list-row limit; description fits 72 chars.
 */
export function formatRfqListRow(rfq: FormattableRfq, index: number): {
  title: string;
  description: string;
  textLine: string;
} {
  const capacity = decimalText(rfq.capacityT, "T");
  const crane = [rfqCraneTypeLabel(rfq), capacity].filter(Boolean).join(" · ");
  const start = rfq.startDateTbc === true ? "Date TBC" : friendlyDate(rfq.requiredStartDate, true);
  // Crane, date and duration never get clipped; only a very long site is shortened.
  const head = [crane, start, rfqDurationLabel(rfq)].filter(Boolean).join(" · ");
  const site = rfqSiteLabel(rfq);
  const room = 72 - head.length - 3; // " · "
  const sitePart = !site ? "" : room <= 3 ? "" : site.length <= room ? site : `${site.slice(0, room - 1).trimEnd()}…`;
  const description = [head, sitePart].filter(Boolean).join(" · ").slice(0, 72);
  return {
    title: String(rfq.rfqNumber ?? "").slice(0, 24),
    description,
    textLine: `${index}. ${[rfq.rfqNumber, description].filter(Boolean).join(" · ")}`,
  };
}

/**
 * Requirement step shown when a vendor taps an RFQ. Only the optional line
 * fields SML chose to share (`includedLineFields`) are included; core hiring
 * facts and the vendor-safe RFQ terms/contact are always shown.
 */
export function formatRfqDetails(rfq: FormattableRfq): string {
  const included = new Set(Array.isArray(rfq.includedLineFields) ? rfq.includedLineFields : []);
  const extra =
    rfq.commercialTermsExtra && typeof rfq.commercialTermsExtra === "object"
      ? (rfq.commercialTermsExtra as Record<string, unknown>)
      : {};
  const clip = (value: string | null) => (value ? value.slice(0, 180) : null);

  const crane = [rfqCraneTypeLabel(rfq), decimalText(rfq.capacityT, " T")]
    .filter(Boolean)
    .join(" · ");
  const site = [rfqSiteLabel(rfq), cleanText(rfq.sitePincode)].filter(Boolean).join(" · ");
  const start = rfq.startDateTbc === true ? "To be confirmed" : friendlyDate(rfq.requiredStartDate, true);

  const core: Array<[string, string | null]> = [
    ["RFQ", cleanText(rfq.rfqNumber)],
    ["Crane", crane],
    ["Site", site],
    ["Start", start],
    ["Duration", rfqDurationLabel(rfq)],
  ];

  // Same allow-list as `RFQ_LINE_FIELD_KEYS` / `FIELD_PAIRS` in rfq-line-fields.ts.
  const optionalFields: Array<[RfqLineFieldKey, string, string | null]> = [
    ["applicationDescription", "Application", cleanText(rfq.applicationDescription)],
    ["liftLoadT", "Weight to lift", decimalText(rfq.liftLoadT, " T")],
    ["liftHeightM", "Lift height", decimalText(rfq.liftHeightM, " m")],
    ["craneConfiguration", "Configuration", cleanText(rfq.configuration)],
    ["workingDaysPerMonth", "Working days / month", decimalText(rfq.workingDaysPerMonth)],
    ["otCharges", "OT charges", cleanText(rfq.otCharges)],
    ["breakdownTerms", "Breakdown charges", cleanText(rfq.breakdownTerms)],
    ["dieselScope", "Diesel scope", cleanText(rfq.dieselScope)],
    ["workingHoursShift", "Working hours / shift", cleanText(rfq.workingHoursShift)],
    ["craneAgeCriteriaYears", "Max crane age", decimalText(rfq.craneAgeCriteriaYears, " years")],
    ["supportCraneScope", "Support crane", cleanText(rfq.supportCrane)],
    ["steelMatsGroundPrepScope", "Mats / ground prep", cleanText(rfq.steelMatsGroundPrep)],
    ["ehsHrCompliance", "EHS / HR", cleanText(rfq.ehsHrRequirements)],
    ["insuranceTerms", "Insurance", cleanText(rfq.insuranceTerms)],
    ["additionalManpowerScope", "Additional manpower", cleanText(extra.additionalManpowerScope)],
    ["rowScope", "ROW scope", cleanText(extra.rowScope)],
    ["specialRemarks", "Special remarks", cleanText(extra.specialRemarks)],
  ];
  const optional: Array<[string, string | null]> = optionalFields.flatMap(([key, label, value]) =>
    included.has(key) && value ? [[label, clip(value)] as [string, string | null]] : [],
  );

  // Vendor-visible RFQ fields, shown on the portal requirement without a picker key.
  const terms: Array<[string, string | null]> = [
    ["Payment terms", cleanText(rfq.paymentTerms)],
    ["Mobilisation terms", cleanText(rfq.mobilisationTerms)],
    ["Note from SML", cleanText(rfq.notes)],
  ];
  const contact = [cleanText(rfq.smlContactName), cleanText(rfq.smlContactMobile)].filter(Boolean).join(" · ");

  const lines = [...core, ...optional, ...terms, ...(contact ? [["SML contact", contact] as [string, string]] : [])]
    .flatMap(([label, value]) => (value ? [`${label}: ${value}`] : []));

  // Stay under Meta's 4096-char interactive body cap.
  const out: string[] = [];
  let length = 0;
  for (const line of lines) {
    if (length + line.length + 1 > MAX_RFQ_DETAILS_CHARS) {
      out.push("…");
      break;
    }
    out.push(line);
    length += line.length + 1;
  }
  return out.join("\n");
}

// ---------------------------------------------------------------------------
// Quotation view (same fields and calculation as the portal's offer card)
// ---------------------------------------------------------------------------

const THREAD_STATUS_LABELS: Record<string, string> = {
  WAITING_FOR_VENDOR: "Awaiting quote",
  WAITING_FOR_SML: "Quoted",
  VENDOR_ACCEPTED: "Accepted",
  AWARDED: "Awarded",
  CLOSED: "Not awarded",
};

const CLOSED_REASON_LABELS: Record<string, string> = {
  DECLINED_BY_VENDOR: "Declined",
  WITHDRAWN_BY_VENDOR: "Withdrawn",
  REJECTED_BY_SML: "Not awarded",
  OTHER_VENDOR_AWARDED: "Not awarded",
  OTHER_CRANE_AWARDED: "Not awarded",
  RFQ_CANCELLED: "RFQ cancelled",
  RFQ_EXPIRED: "RFQ expired",
};

const TAX_LABELS: Record<string, string> = {
  EXCLUSIVE_OF_GST: "GST extra",
  INCLUSIVE_OF_GST: "GST included",
};

export function threadStatusLabel(
  status: string,
  offeredBy?: string | null,
  closedReason?: string | null,
): string {
  if (status === "WAITING_FOR_VENDOR" && offeredBy === "SML") return "Countered";
  if (status === "CLOSED" && closedReason) {
    return CLOSED_REASON_LABELS[closedReason] ?? "Not awarded";
  }
  return THREAD_STATUS_LABELS[status] ?? status;
}

export interface FormattableQuotation {
  rfqNumber?: string | null;
  crane?: {
    craneCode?: string | null;
    make: string;
    model: string;
    capacityT: unknown;
    typeOfCrane?: { name: string } | null;
  } | null;
  rentalRate: unknown;
  rateBasis: string;
  mobilisationCharges: unknown;
  demobilisationCharges: unknown;
  taxBasis: string;
  totalQuotedValue: unknown;
  calculationNote?: string | null;
  availabilityConfirmed: boolean;
  availableFrom?: Date | string | null;
  acceptsCommercialTerms?: boolean;
  deviationText?: string | null;
  remarks?: string | null;
  message?: string | null;
  offeredBy?: string | null;
  status?: string | null;
  submittedAt?: Date | string | null;
  threadStatus?: string | null;
  threadClosedReason?: string | null;
  loadChartAttached?: boolean;
}

function inr(value: unknown): string {
  const n = Number(value);
  return Number.isFinite(n) ? formatInr(n, 2) : "—";
}

/**
 * Everything the portal's current-offer card shows, in readable words:
 * RFQ, crane (ref, make, model, capacity), rate + basis, GST basis, mob/demob,
 * total with the portal's stored calculation note, availability, deviation,
 * message, load chart, status and submitted date.
 */
export function formatQuotationView(quote: FormattableQuotation): string {
  const crane = quote.crane;
  const craneText = crane
    ? [
        cleanText(crane.craneCode),
        craneTypeLabel(crane.typeOfCrane?.name),
        `${cleanText(crane.make)} ${cleanText(crane.model)}`.trim(),
        decimalText(crane.capacityT, " T"),
      ]
        .filter(Boolean)
        .join(" · ")
    : "Crane: —";
  const basis = quote.rateBasis === "PER_DAY" ? "per day" : "per month";
  const date = quote.availableFrom
    ? formatDate(quote.availableFrom as Date | string)
    : null;
  const submitted = quote.submittedAt ? formatDateTime(quote.submittedAt as Date | string) : null;
  const status = threadStatusLabel(
    quote.threadStatus ?? quote.status ?? "WAITING_FOR_SML",
    quote.offeredBy,
    quote.threadClosedReason,
  );
  const lines = [
    `Your quote for ${cleanText(quote.rfqNumber) ?? "this RFQ"}:`,
    `Crane: ${craneText}`,
    `Rental rate: ${inr(quote.rentalRate)} ${basis}`,
    `GST basis: ${TAX_LABELS[quote.taxBasis] ?? quote.taxBasis}`,
    `Mobilisation: ${inr(quote.mobilisationCharges)}`,
    `Demobilisation: ${inr(quote.demobilisationCharges)}`,
    `Total: ${inr(quote.totalQuotedValue)}`,
    ...(quote.calculationNote ? [`How the total is worked out: ${quote.calculationNote}`] : []),
    `Availability: ${quote.availabilityConfirmed ? "Confirmed" : "Not confirmed"}${date ? ` (from ${date})` : ""}`,
    `Commercial terms: ${quote.acceptsCommercialTerms === false ? "Not accepted" : "Accepted"}`,
    ...(cleanText(quote.deviationText) ? [`Deviation: ${cleanText(quote.deviationText)}`] : ["Deviation: None"]),
    ...(cleanText(quote.message) ? [`Message: ${cleanText(quote.message)}`] : []),
    `Load chart: ${quote.loadChartAttached ? "Attached" : "Not attached"}`,
    `Status: ${status}`,
    ...(submitted ? [`Submitted: ${submitted}`] : []),
  ];
  let out: string[] = [];
  let length = 0;
  for (const line of lines) {
    if (length + line.length + 1 > 3600) {
      out.push("…");
      break;
    }
    out.push(line);
    length += line.length + 1;
  }
  return out.join("\n");
}
