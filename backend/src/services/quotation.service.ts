import { createHash } from "node:crypto";
import { emailAmount, emailDistance, formatCapacityT, formatDate } from "../lib/emailFormat";
import { env } from "../config/env";
import { prisma } from "../lib/database";
import { CRANE_STATUS_LABELS, craneFreeFrom, isFreeBy } from "../lib/craneStatus";
import type { Prisma } from "../generated/prisma/client";
import { AppError } from "../middleware/errorHandler";
import type { AuthedRequest } from "../middleware/auth";
import { recordAudit } from "./audit.service";
import { distanceBetween } from "./distance.service";
import { withinBestFitCapacity } from "./candidate.service";
import { resolveSiteAnchor } from "./site-anchor.service";
import { onQuotesReceived, onUnderEvaluation } from "./enquiryTrail.service";
import { assertRateLimits, getSettings } from "../utils/settings";
import { getMasterLists } from "../utils/masterLists";
import { taggedCraneIdsOf } from "./rfq-snapshot";
import { Raw, sendTemplate } from "./email.service";
import {
  quotationMarkSchema,
  type QuotationMarkInput,
} from "../validation/quotationMarkFields";
import {
  findOverlappingReservation,
  reservationWindowForRfq,
} from "./reservations.service";
import {
  submitQuotationSchema,
  reviseQuotationSchema,
  withdrawQuotationSchema,
  vendorInboxQuerySchema,
  calculateTotal,
  type SubmitQuotationInput,
  type ReviseQuotationInput,
  type VendorInboxQuery,
} from "../validation/quotationFields";
import {
  startOfUtcDay,
  todayUtcMidnight,
  toCalendarDateString,
} from "../lib/dates";
import {
  AttachmentKind,
  CraneStatus,
  DistanceMethod,
  type DurationUnit,
  OfferParty,
  QuotationStatus,
  QuoteSource,
  RateBasis,
  TaxBasisOfQuotation,
  RfqStatus,
  ThreadClosedReason,
  ThreadStatus,
} from "../generated/prisma/client";
import { storage } from "../lib/storage";
import type { ValidatedUpload } from "../middleware/upload";

/**
 * Vendor RFQ inbox and quotation submission (brief 7.6–7.8, with the rules of 6.7).
 *
 * **This is a different surface from M4's internal RFQ service.** That file owns
 * the `Rfq` and refuses every vendor. This one owns the vendor's relationship to
 * an RFQ, which is their own `RfqVendorRecipient` row. A vendor is never handed
 * an `Rfq` by id: every read resolves through their recipient row, so an RFQ
 * they were not sent does not exist as far as this service is concerned — not as
 * a 403 they could read into an existence answer.
 *
 * **Brief 6.7 splits rules into blocks and warnings, and this file keeps that
 * split exactly.** Blocks (crane ownership, status, rate, deadline)
 * throw. Warnings (wrong type, too old, frees up late) are computed, stored on
 * the quotation and shown to both sides. Making a warning a block would stop a
 * vendor offering their best alternative crane, which is precisely what they do
 * when their nearest machine is out on another job.
 *
 * **Revisions never overwrite.** Each revision is a new version row and the old
 * one stays, because "the latest counts" is a statement about which row sales
 * should compare, not a licence to delete what the vendor said last Tuesday.
 */
export interface Actor {
  id: string;
  email: string;
  role: AuthedRequest["user"]["role"];
  vendorId: string | null;
}

export function auditActor(actor: Actor): AuthedRequest["user"] {
  return {
    id: actor.id,
    email: actor.email,
    role: actor.role,
    vendorId: actor.vendorId,
  } as AuthedRequest["user"];
}

/**
 * A vendor needs a vendor record before they can hold a recipient row or a crane.
 * A vendor account without one is a provisioning fault, and failing open here
 * would put one vendor's RFQs in front of another.
 */
export function requireVendorId(actor: Actor): string {
  if (!actor.vendorId) {
    throw AppError.forbidden("Your account is not linked to a vendor");
  }
  return actor.vendorId;
}

/**
 * Internal users may read quotations for support, but only a vendor's own may
 * change them. Internal access to this file at all is for the award service,
 * which arrives with M7.
 */
export function assertVendor(actor: Actor): void {
  if (actor.role !== "vendor_user") {
    throw AppError.forbidden("Only a vendor can answer an RFQ");
  }
}

// ---------------------------------------------------------------------------
// Recipient resolution
// ---------------------------------------------------------------------------

const RECIPIENT_SELECT = {
  id: true,
  vendorId: true,
  createdAt: true,
  firstViewedAt: true,
  emails: true,
  candidateSnapshot: true,
  rfq: {
    select: {
      id: true,
      rfqNumber: true,
      enquiryNo: true,
      lineNo: true,
      enquiryLineId: true,
      craneType: true,
      capacityT: true,
      capacityNote: true,
      applicationDescription: true,
      loadDescription: true,
      mainBoomM: true,
      jibLengthM: true,
      liftLoadT: true,
      liftHeightM: true,
      workingRadiusM: true,
      fixedJibM: true,
      luffingJibM: true,
      windJibM: true,
      startDateTbc: true,
      workingDaysPerMonth: true,
      siteLocation: true,
      siteStateCode: true,
      sitePincode: true,
      siteLatitude: true,
      siteLongitude: true,
      requiredStartDate: true,
      durationValue: true,
      durationUnit: true,
      configuration: true,
      otCharges: true,
      breakdownTerms: true,
      dieselScope: true,
      workingHoursShift: true,
      craneAgeCriteriaYears: true,
      accommodationConveyance: true,
      paymentTerms: true,
      mobilisationTerms: true,
      supportCrane: true,
      steelMatsGroundPrep: true,
      ehsHrRequirements: true,
      insuranceTerms: true,
      extensionClause: true,
      notes: true,
      commercialTermsExtra: true,
      smlContactName: true,
      smlContactMobile: true,
      smlContactEmail: true,
      status: true,
      createdById: true,
      createdAt: true,
      siteState: { select: { name: true } },
      craneTypeRef: { select: { name: true } },
    },
  },
} satisfies Prisma.RfqVendorRecipientSelect;

export type RecipientRow = Prisma.RfqVendorRecipientGetPayload<{
  select: typeof RECIPIENT_SELECT;
}>;

/**
 * Brief 6's day-basis context for the total: the admin setting decides which
 * month conversion applies, and the RFQ supplies its own working-days figure.
 * Cached by the settings module, so fetching it per call is fine.
 */
export async function dayBasisFor(rfq: RecipientRow["rfq"]) {
  const settings = await getSettings();
  return {
    rateDayBasis: settings.rateDayBasis,
    workingDaysPerMonth: rfq.workingDaysPerMonth,
  };
}

type LiveQuotationRow = {
  id: string;
  rfqId: string;
  version: number;
  totalQuotedValue: Prisma.Decimal;
  status: QuotationStatus;
  submittedAt: Date;
};

/**
 * This vendor's live (latest, not withdrawn) quotations for the given RFQs,
 * keyed by RFQ id.
 *
 * Fetched separately rather than through the recipient: quotations hang off the
 * RFQ and the vendor, and `RfqVendorRecipient` deliberately has no quotations
 * relation. Every query still filters on the token's `vendorId`.
 */
async function liveQuotationsByRfq(
  rfqIds: string[],
  vendorId: string,
): Promise<Map<string, LiveQuotationRow[]>> {
  const grouped = new Map<string, LiveQuotationRow[]>();
  if (rfqIds.length === 0) return grouped;

  const quotations = await prisma.quotation.findMany({
    where: {
      rfqId: { in: rfqIds },
      vendorId,
      isLatest: true,
      status: { not: QuotationStatus.WITHDRAWN },
    },
    select: {
      id: true,
      rfqId: true,
      version: true,
      totalQuotedValue: true,
      status: true,
      submittedAt: true,
    },
    // Newest submission first, because the inbox reports one figure as "your
    // quote" for an RFQ. Version order only means anything inside a single
    // crane's series: two cranes quoted once each are both version 1, so ordering
    // by version left which total the vendor saw up to the database.
    orderBy: [{ submittedAt: "desc" }, { id: "desc" }],
  });

  for (const quotation of quotations) {
    const rows = grouped.get(quotation.rfqId) ?? [];
    rows.push(quotation);
    grouped.set(quotation.rfqId, rows);
  }
  return grouped;
}

/**
 * Loads the caller's own recipient row for an RFQ.
 *
 * The vendor id comes from the token and is part of the where clause, so a
 * guessed RFQ id cannot reach another vendor's recipient — there is no query to
 * filter afterwards and therefore nothing to forget.
 *
 * A cancelled RFQ is still readable: the vendor needs to see why it stopped, and
 * an empty inbox entry would be a worse answer than an explanation.
 */
export async function loadRecipient(
  rfqId: string,
  actor: Actor,
): Promise<RecipientRow> {
  const vendorId = requireVendorId(actor);
  const recipient = await prisma.rfqVendorRecipient.findFirst({
    where: { rfqId, vendorId },
    select: RECIPIENT_SELECT,
  });
  // Deliberately 404 rather than 403 for an RFQ this vendor was never sent.
  if (!recipient) throw AppError.notFound("That RFQ was not sent to you");

  return recipient;
}

/** The same scoped read for an SML user who already knows the vendor id. */
export async function loadRecipientByVendor(
  rfqId: string,
  vendorId: string,
): Promise<RecipientRow> {
  const recipient = await prisma.rfqVendorRecipient.findFirst({
    where: { rfqId, vendorId },
    select: RECIPIENT_SELECT,
  });
  if (!recipient) throw AppError.notFound("That vendor was not sent this RFQ");
  return recipient;
}

/**
 * An awarded, cancelled or expired RFQ is readable but dead: the vendor must
 * see why it stopped. Thread status, not a deadline, decides whose turn it is
 * while open.
 */
export function assertOpen(recipient: RecipientRow): void {
  if (recipient.rfq.status === RfqStatus.CANCELLED) {
    throw AppError.conflict(
      "SML cancelled this RFQ, so it can no longer be quoted. Contact SML if that looks wrong.",
    );
  }
  if (recipient.rfq.status === RfqStatus.AWARDED) {
    throw AppError.conflict(
      "SML has awarded this RFQ, so quotations can no longer be submitted or changed.",
    );
  }
  if (recipient.rfq.status === RfqStatus.EXPIRED) {
    throw AppError.conflict(
      "This RFQ has expired — its start date has passed, so it can no longer be quoted. Contact SML if the dates have changed.",
    );
  }
}

/**
 * The availability confirmation (brief 6.7), unless the start date is TBC
 * (brief A3): without a fixed start the question has no answer, so the vendor
 * is warned in `computeWarnings` instead of being blocked here.
 */
export function assertAvailability(
  rfq: RecipientRow["rfq"],
  input: { availabilityConfirmed?: boolean | null },
): void {
  if (rfq.startDateTbc === true) return;
  if (input.availabilityConfirmed !== true) {
    throw AppError.badRequest(
      "Confirm the crane is available for this requirement",
    );
  }
}

// ---------------------------------------------------------------------------
// Crane eligibility and warnings
// ---------------------------------------------------------------------------

const CRANE_SELECT = {
  id: true,
  serialRegistrationNo: true,
  craneCode: true,
  typeOfCraneCode: true,
  capacityT: true,
  yom: true,
  mainBoomM: true,
  fixedJibM: true,
  luffingJibM: true,
  windJibM: true,
  make: true,
  model: true,
  currentStatus: true,
  currentLocation: true,
  stateCode: true,
  latitude: true,
  longitude: true,
  availableFrom: true,
  isActive: true,
  loadChartFileRef: true,
  loadChartFileName: true,
  typeOfCrane: { select: { name: true } },
  state: { select: { name: true } },
} satisfies Prisma.CraneSelect;

export type QuotingCrane = Prisma.CraneGetPayload<{ select: typeof CRANE_SELECT }>;

/**
 * Loads a crane and checks it is the vendor's to quote.
 *
 * Ownership is part of the where clause, not a comparison afterwards: a vendor
 * who posts another vendor's crane id gets the same 404 as a nonexistent one, so
 * the endpoint cannot be used to discover that a particular crane exists.
 */
export async function loadQuotingCrane(
  craneId: string,
  actor: Actor,
): Promise<QuotingCrane> {
  return loadCraneForVendor(craneId, requireVendorId(actor));
}

/**
 * The same scoped read without a vendor actor. Negotiation acceptance is done
 * by SML, but the availability check still needs the crane to be resolved
 * through its owner so a forged crane id cannot pass.
 */
export async function loadCraneForVendor(
  craneId: string,
  vendorId: string,
): Promise<QuotingCrane> {
  const crane = await prisma.crane.findFirst({
    where: { id: craneId, vendorId },
    select: CRANE_SELECT,
  });
  if (!crane) throw AppError.notFound("That crane is not in your fleet");
  return crane;
}

/**
 * Loads any existing crane record for a quote thread.
 *
 * A vendor may answer an RFQ with a crane that is not in its own fleet, so the
 * thread's vendor and the crane's owner are allowed to differ. The record still
 * has to exist; the quotability checks (active, maintenance, reservations) run
 * after this, unchanged.
 */
export async function loadCraneForQuote(craneId: string): Promise<QuotingCrane> {
  const crane = await prisma.crane.findUnique({
    where: { id: craneId },
    select: CRANE_SELECT,
  });
  if (!crane) throw AppError.notFound("That crane was not found");
  return crane;
}

const isoDay = (date: Date) => date.toISOString().slice(0, 10);

/**
 * Why a crane cannot be quoted on this RFQ by its type and status (decided
 * 2026-12-14). Empty when it can.
 * - CRANE_TYPE_DIFFERS: only the requested crane type can be quoted.
 * - CRANE_AVAILABILITY_UNKNOWN: its status gives no date (Mobilization,
 *   Demobilising, Not available without a date); the vendor updates it first.
 * - CRANE_FREE_AFTER_START: free only after the required start date.
 * A start date still to be confirmed skips the two availability checks.
 */
export function quoteBlockers(
  rfq: { craneType: string; craneTypeRef: { name: string }; requiredStartDate: Date; startDateTbc?: boolean | null },
  crane: Pick<QuotingCrane, "typeOfCraneCode" | "typeOfCrane" | "currentStatus" | "availableFrom">,
): Array<{ code: string; message: string }> {
  const blockers: Array<{ code: string; message: string }> = [];
  if (crane.typeOfCraneCode !== rfq.craneType) {
    blockers.push({
      code: "CRANE_TYPE_DIFFERS",
      message: `This RFQ asks for a ${rfq.craneTypeRef.name}; this crane is a ${crane.typeOfCrane.name}. Quote a crane of the requested type.`,
    });
  }
  if (rfq.startDateTbc === true) return blockers;
  const label = CRANE_STATUS_LABELS[crane.currentStatus as keyof typeof CRANE_STATUS_LABELS] ?? crane.currentStatus;
  const free = craneFreeFrom(crane);
  if (free.kind === "unknown") {
    blockers.push({
      code: "CRANE_AVAILABILITY_UNKNOWN",
      message: `This crane is ${label} with no date it becomes available. Update its status and date before quoting.`,
    });
  } else if (!isFreeBy(crane, rfq.requiredStartDate)) {
    blockers.push({
      code: "CRANE_FREE_AFTER_START",
      message: `This crane is ${label} until ${isoDay(free.kind === "date" ? free.date : rfq.requiredStartDate)}, after the required start date of ${isoDay(rfq.requiredStartDate)}. Pick another crane or update its date.`,
    });
  }
  return blockers;
}

/**
 * The cranes that cannot be quoted (brief 6.7 as revised, phase B3, and the
 * crane-status rules of 2026-12-14).
 *
 * A vendor's own quote or revision is refused for a different crane type, or a
 * crane whose status says it is not free by the required start (or does not
 * say when). `enforceStatusRules: false` is for offers that cannot be bounced
 * back to a form (email/WhatsApp replies): those carry the same findings as
 * warnings instead (see `computeWarnings`).
 *
 * The commitment check stays the *reservation*: a crane with an ACTIVE
 * reservation overlapping the RFQ's window is already committed elsewhere.
 */
export async function assertCraneQuotable(
  crane: QuotingCrane,
  rfq: RecipientRow["rfq"],
  options: { enforceStatusRules?: boolean } = {},
): Promise<void> {
  if (!crane.isActive) {
    throw AppError.badRequest("That crane is deactivated");
  }
  if (options.enforceStatusRules !== false) {
    const [first] = quoteBlockers(rfq, crane);
    if (first) throw new AppError(first.message, 400, first.code);
  }

  const window = reservationWindowForRfq(rfq);
  if (!window) return;
  const clash = await findOverlappingReservation(crane.id, window.start, window.end);
  if (clash) {
    throw AppError.badRequest(
      `That crane is reserved on an SML contract for ${formatDate(clash.startDate)} – ${formatDate(clash.endDate)} and cannot be quoted`,
    );
  }
}

/**
 * Advisories for sales, stored not thrown (brief 6.7).
 *
 * Each one is a mismatch between the crane and the requirement that the vendor
 * may be answering deliberately:
 *
 * - a different crane type or a smaller capacity is usually the vendor offering
 *   a substitute, which is a legitimate and useful answer;
 * - a YOM outside the customer's age criteria is a commercial decision, not a
 *   data error — the customer's own criteria are sometimes negotiable;
 * - a RESERVED crane whose release date falls after the required start means the
 *   work cannot begin on time, which sales must see even though the vendor is
 *   within their rights to offer it.
 *
 * Returns codes plus a sentence for each, so the stored `warnings` column is
 * machine-readable for the M7 comparison screen and human-readable in the email.
 */
export function computeWarnings(
  rfq: RecipientRow["rfq"],
  crane: QuotingCrane,
): Array<{ code: string; message: string }> {
  const warnings: Array<{ code: string; message: string }> = [];

  if (crane.typeOfCraneCode !== rfq.craneType) {
    warnings.push({
      code: "crane_type_differs",
      message:
        `Crane type is ${crane.typeOfCrane.name}, but the requirement is ` +
        `${rfq.craneTypeRef.name}.`,
    });
  }

  // "Differs from the requirement" (brief 6.7), not merely "is smaller": a
  // 100 t crane offered against a 60 t requirement is still a difference sales
  // should see before they promise that machine to the customer. Kept separate
  // from the type warning so the UI can say which of the two moved.
  if (Number(crane.capacityT) !== Number(rfq.capacityT)) {
    warnings.push({
      code:
        Number(crane.capacityT) < Number(rfq.capacityT)
          ? "capacity_below_requirement"
          : "capacity_above_requirement",
      message:
        Number(crane.capacityT) < Number(rfq.capacityT)
          ? `Crane capacity is ${formatCapacityT(crane.capacityT)}, below the ${formatCapacityT(rfq.capacityT)} required.`
          : `Crane capacity is ${formatCapacityT(crane.capacityT)}, against the ${formatCapacityT(rfq.capacityT)} required.`,
    });
  }

  // Brief A3: structurable boom requirement, so the shortfall is computed from
  // two numbers rather than left to a human to spot in free text. Warning, not
  // a block: the vendor may have a reason (a different jib combination, a
  // newer crane with a longer reach) that sales can judge.
  if (
    rfq.mainBoomM !== null &&
    rfq.mainBoomM !== undefined &&
    crane.mainBoomM !== null &&
    Number(crane.mainBoomM) < Number(rfq.mainBoomM)
  ) {
    warnings.push({
      code: "boom_shorter_than_required",
      message:
        `This crane's main boom is ${Number(crane.mainBoomM)} m, below the ` +
        `${Number(rfq.mainBoomM)} m the requirement asks for.`,
    });
  }

  // P0 A6: jib shortfall. A crane can carry a fixed, luffing or wind jib, so
  // the comparison uses the longest one on file; a crane with no jib recorded
  // is not warned about, because "unknown" is not "too short".
  const jibLengths = [crane.fixedJibM, crane.luffingJibM, crane.windJibM]
    .filter((v): v is NonNullable<typeof v> => v !== null && v !== undefined)
    .map((v) => Number(v));
  if (
    rfq.jibLengthM !== null &&
    rfq.jibLengthM !== undefined &&
    jibLengths.length > 0 &&
    Math.max(...jibLengths) < Number(rfq.jibLengthM)
  ) {
    warnings.push({
      code: "jib_shorter_than_required",
      message:
        `This crane's jib is ${Math.max(...jibLengths)} m, below the ` +
        `${Number(rfq.jibLengthM)} m the requirement asks for.`,
    });
  }

  // Brief A3: the vendor is told the start date is not fixed yet, so the
  // availability question they are not asked does not read as an oversight.
  if (rfq.startDateTbc === true) {
    warnings.push({
      code: "start_date_tbc",
      message:
        "The customer has not fixed a start date yet, so no availability confirmation is required.",
    });
  }

  if (
    rfq.craneAgeCriteriaYears !== null &&
    crane.yom !== null &&
    new Date().getUTCFullYear() - crane.yom > rfq.craneAgeCriteriaYears
  ) {
    warnings.push({
      code: "yom_outside_criteria",
      message:
        `Crane is ${new Date().getUTCFullYear() - crane.yom} years old, ` +
        `outside the customer's criterion of ${rfq.craneAgeCriteriaYears} years or newer.`,
    });
  }

  // The status findings as warnings: a vendor's own quote is blocked on them
  // before this point, so they only ever show on offers that could not be
  // bounced back (email/WhatsApp replies) or on offers made before the rule.
  for (const blocker of quoteBlockers(rfq, crane)) {
    if (blocker.code === "CRANE_TYPE_DIFFERS") continue; // warned above as crane_type_differs
    warnings.push({
      code: blocker.code === "CRANE_FREE_AFTER_START" ? "available_after_required_start" : "availability_unknown",
      message: blocker.message.replace(/ (Update|Pick another crane).*$/, ""),
    });
  }

  return warnings;
}

/**
 * The load-chart rule (brief 6.7): a load chart must exist on the crane or be
 * attached to the quotation.
 *
 * Three ways to satisfy it, in the order a vendor would try them: the file
 * already on the crane record, a file uploaded with this submission, or one
 * already attached to this crane's earlier version of this RFQ — a revision is
 * the same crane on the same job, so making the vendor re-upload the same chart
 * would be pure friction. The message names the missing thing, because "load
 * chart required" tells a vendor nothing about what to do next.
 */
function assertLoadChart(
  crane: QuotingCrane,
  attachedToSeries: boolean,
  file: ValidatedUpload | null,
): void {
  if (crane.loadChartFileRef || crane.loadChartFileName) return;
  if (attachedToSeries || file !== null) return;
  throw AppError.badRequest(
    "Upload a load chart for this crane, or attach one to this quotation, before quoting",
  );
}

/**
 * Whether this crane's series already carries a load chart.
 *
 * Used to let a revision rely on the chart submitted with version 1.
 */
async function seriesHasLoadChart(
  rfqId: string,
  vendorId: string,
  craneId: string,
): Promise<boolean> {
  const existing = await prisma.quotation.findFirst({
    where: {
      rfqId,
      vendorId,
      craneId,
      attachments: { some: { kind: AttachmentKind.LOAD_CHART } },
    },
    select: { id: true },
  });
  return existing !== null;
}

// ---------------------------------------------------------------------------
// Total and warnings preview
// ---------------------------------------------------------------------------

/**
 * The figures a vendor sees before submitting (brief 6.7: "the vendor sees the
 * total before submitting").
 *
 * This is a read: it prices a hypothetical quotation so the form can show the
 * total and the warnings without the vendor having to submit to find out. It
 * touches no rows, and it deliberately does not email anyone.
 */
export async function previewQuotation(
  rfqId: string,
  raw: unknown,
  actor: Actor,
) {
  assertVendor(actor);
  const recipient = await loadRecipient(rfqId, actor);
  const input: SubmitQuotationInput = submitQuotationSchema.parse(raw);
  assertRateLimits(input.rentalRate, input.rateBasis, await getSettings());
  const crane = await loadQuotingCrane(input.craneId, actor);
  await assertCraneQuotable(crane, recipient.rfq);

  const { rentalCharge, total, note } = calculateTotal({
    rentalRate: input.rentalRate,
    rateBasis: input.rateBasis,
    durationValue: Number(recipient.rfq.durationValue),
    durationUnit: recipient.rfq.durationUnit,
    mobilisationCharges: input.mobilisationCharges,
    demobilisationCharges: input.demobilisationCharges,
    dayBasis: await dayBasisFor(recipient.rfq),
  });

  const distance = await distanceToSite(recipient.rfq, crane);

  // The same guards the submit path runs, reported instead of thrown: a preview
  // that quietly adds up numbers for an RFQ the vendor can no longer act on
  // reads as an invitation the API will then refuse.
  let blockedReason: string | null = null;
  try {
    assertOpen(recipient);
    await assertCraneQuotable(crane, recipient.rfq);
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    blockedReason = error.message;
  }

  return {
    preview: {
      rentalCharge,
      mobilisationCharges: input.mobilisationCharges,
      demobilisationCharges: input.demobilisationCharges,
      taxBasis: input.taxBasis,
      totalQuotedValue: total,
      calculationNote: note,
      warnings: computeWarnings(recipient.rfq, crane),
      loadChartOnFile: Boolean(
        crane.loadChartFileRef || crane.loadChartFileName,
      ),
      // Submission still needs a load chart on the file or attached to the
      // quotation, and preview has no attachment yet.
      loadChartSatisfied: Boolean(
        crane.loadChartFileRef || crane.loadChartFileName,
      ),
      distanceKm: distance?.km ?? null,
      distanceMethod: distance?.method ?? null,
      distanceApproximate: distance?.approximate ?? false,
      canSubmit: blockedReason === null,
      blockedReason,
    },
  };
}

// ---------------------------------------------------------------------------
// Distance and crane snapshot
// ---------------------------------------------------------------------------

/**
 * Distance from the crane to the job site, for storage on the quotation.
 *
 * Stored, never recalculated on read, because the number in the comparison
 * screen has to be the one the vendor was shown when they quoted. A missing
 * site pin no longer means "unavailable": the RFQ's city/state can place an
 * approximate site anchor, and that estimate is returned with its approximate
 * flag so the UI keeps the ≈ label. It is still null when neither end is
 * placeable, which is the honest unavailable case.
 */
export async function distanceToSite(
  rfq: RecipientRow["rfq"],
  crane: { latitude: unknown; longitude: unknown },
) {
  const site = await resolveSiteAnchor(rfq);
  if (
    !site ||
    crane.latitude === null ||
    crane.latitude === undefined ||
    crane.longitude === null ||
    crane.longitude === undefined
  ) {
    return null;
  }
  const origin = { lat: Number(crane.latitude), lng: Number(crane.longitude) };
  if (!Number.isFinite(origin.lat) || !Number.isFinite(origin.lng)) return null;

  const distance = await distanceBetween(origin, site.point);
  if (!distance) return null;
  return { ...distance, approximate: distance.approximate || site.approximate };
}

/** Crane state at the moment of quoting, so history can show what was offered. */
export function craneSnapshot(crane: QuotingCrane) {
  return {
    craneId: crane.id,
    serialRegistrationNo: crane.serialRegistrationNo,
    craneCode: crane.craneCode,
    typeOfCraneCode: crane.typeOfCraneCode,
    typeOfCraneName: crane.typeOfCrane.name,
    capacityT: Number(crane.capacityT),
    make: crane.make,
    model: crane.model,
    yom: crane.yom,
    currentStatus: crane.currentStatus,
    currentLocation: crane.currentLocation,
    stateCode: crane.stateCode,
    stateName: crane.state.name,
    latitude: crane.latitude === null ? null : Number(crane.latitude),
    longitude: crane.longitude === null ? null : Number(crane.longitude),
  } as const;
}

function craneLabel(crane: QuotingCrane): string {
  return `${crane.craneCode} · ${crane.typeOfCrane.name} ${formatCapacityT(crane.capacityT)} — ${crane.serialRegistrationNo}`;
}

// ---------------------------------------------------------------------------
// Inbox (brief 7.6)
// ---------------------------------------------------------------------------

/**
 * The one vendor-facing status for an RFQ, shared by the inbox and the detail
 * header so the same RFQ can never carry two different labels.
 *
 * An award wins; only when every thread is closed is the RFQ closed; otherwise
 * an open thread says whose move it is.
 */
export type VendorRfqRollupStatus = "YOUR_TURN" | "AWAITING_SML" | "AWARDED" | "CLOSED" | "EXPIRED";

export function vendorRfqRollupStatus(
  statuses: readonly ThreadStatus[],
  rfqStatus: RfqStatus = RfqStatus.OPEN,
): VendorRfqRollupStatus {
  // An expired RFQ is over for the vendor whatever the threads say: its start
  // date has passed, so no quote can still land.
  if (rfqStatus === RfqStatus.EXPIRED) return "EXPIRED";
  const rfqOpen = rfqStatus === RfqStatus.OPEN;
  // Sent to the vendor without a tagged crane: nothing is closed, the vendor
  // still has to quote one of its cranes.
  if (statuses.length === 0) return rfqOpen ? "YOUR_TURN" : "CLOSED";
  if (statuses.includes(ThreadStatus.AWARDED)) return "AWARDED";
  if (statuses.length > 0 && statuses.every((status) => status === ThreadStatus.CLOSED)) {
    return "CLOSED";
  }
  if (statuses.includes(ThreadStatus.WAITING_FOR_VENDOR)) return "YOUR_TURN";
  if (
    statuses.includes(ThreadStatus.WAITING_FOR_SML) ||
    statuses.includes(ThreadStatus.VENDOR_ACCEPTED)
  ) {
    return "AWAITING_SML";
  }
  return "CLOSED";
}

type InboxFleetCrane = Awaited<ReturnType<typeof loadVendorFleetForInbox>>[number];

/**
 * The vendor's own cranes that could take a new job: active and approved. Each
 * RFQ then keeps those of its type whose status says they are free by its
 * start (Available, or a dated status ending by then) — see `matchFleet`.
 */
function loadVendorFleetForInbox(vendorId: string) {
  return prisma.crane.findMany({
    where: { vendorId, isActive: true },
    select: {
      typeOfCraneCode: true,
      capacityT: true,
      currentStatus: true,
      availableFrom: true,
      reservations: {
        where: { status: "ACTIVE" },
        select: { startDate: true, endDate: true },
      },
    },
  });
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The first day on or after `from` from which the crane is free for `days`
 * days in a row: no active booking or block touches that stretch. Bookings
 * can chain back to back, so it keeps stepping past each one it meets.
 */
function firstFreeStart(crane: InboxFleetCrane, from: Date, days: number): Date {
  let start = startOfUtcDay(from);
  for (let moved = true; moved; ) {
    moved = false;
    const end = new Date(start.getTime() + (days - 1) * DAY_MS);
    for (const booking of crane.reservations) {
      if (startOfUtcDay(booking.startDate) <= end && startOfUtcDay(booking.endDate) >= start) {
        start = new Date(startOfUtcDay(booking.endDate).getTime() + DAY_MS);
        moved = true;
      }
    }
  }
  return start;
}

/**
 * How many of the vendor's cranes fit the RFQ and are free for the whole hire
 * period, and, when none is, the earliest date a fitting crane could start a
 * hire of the same length.
 *
 * The eligibility rule mirrors the shared matching service in
 * `candidate.service.ts` so the vendor's "Your cranes" counts agree with the
 * RFQ Vendors tab: exact type, capacity inside the best-fit band, an offerable
 * status (Available, or Reserved with a release date on or before the start),
 * and no overlapping ACTIVE reservation for the hire window. `fit` is that
 * offerable set; `freeForPeriod` is the Available subset of it. `nextFreeDate`
 * still looks past current bookings for a fitting crane, using the fleet that
 * `loadVendorFleetForInbox` already loaded (no extra queries per RFQ).
 */
function matchFleet(
  fleet: InboxFleetCrane[],
  rfq: { craneType: string; capacityT: unknown; start: Date; durationValue: number; durationUnit: DurationUnit },
) {
  const today = todayUtcMidnight();
  const start = rfq.start > today ? startOfUtcDay(rfq.start) : today;
  // A start already past is checked from today, for the same length of hire.
  const window = reservationWindowForRfq({
    requiredStartDate: start,
    startDateTbc: false,
    durationValue: rfq.durationValue,
    durationUnit: rfq.durationUnit,
  })!;
  const days = Math.round((window.end.getTime() - window.start.getTime()) / DAY_MS) + 1;

  // A missing capacity means "any tonnage of this type", as the shared service
  // decides it (its best-fit band only applies when a capacity is present).
  const required =
    rfq.capacityT === null ||
    rfq.capacityT === undefined ||
    !Number.isFinite(Number(rfq.capacityT))
      ? null
      : Number(rfq.capacityT);
  const fitsType = (crane: InboxFleetCrane) =>
    crane.typeOfCraneCode === rfq.craneType &&
    (required === null || withinBestFitCapacity(required, Number(crane.capacityT)));
  const statusAllowed = (crane: InboxFleetCrane) => isFreeBy(crane, start);
  const overlapsWindow = (crane: InboxFleetCrane) =>
    crane.reservations.some(
      (booking) =>
        startOfUtcDay(booking.startDate).getTime() <= window.end.getTime() &&
        startOfUtcDay(booking.endDate).getTime() >= window.start.getTime(),
    );

  const eligible = fleet.filter(
    (crane) => fitsType(crane) && statusAllowed(crane) && !overlapsWindow(crane),
  );
  const fit = eligible.length;
  const freeForPeriod = eligible.filter(
    (crane) => crane.currentStatus === CraneStatus.AVAILABLE,
  ).length;

  // When nothing is free for the whole period, the earliest day a fitting but
  // currently booked crane could start a hire of the same length.
  const blocked = fleet.filter(
    (crane) => fitsType(crane) && statusAllowed(crane) && overlapsWindow(crane),
  );
  const later = blocked
    .map((crane) => firstFreeStart(crane, start, days))
    .sort((a, b) => a.getTime() - b.getTime())[0];
  return {
    fit,
    freeForPeriod,
    nextFreeDate: freeForPeriod === 0 && later ? toCalendarDateString(later) : null,
  };
}

type InboxThread = {
  status: ThreadStatus;
  closedReason: ThreadClosedReason | null;
  closedAt: Date | null;
  updatedAt: Date;
  quotations: { totalQuotedValue: Prisma.Decimal; submittedAt: Date; offeredBy: OfferParty; version: number }[];
};

const RUPEES = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });

/**
 * The newest thing that happened on this RFQ, as the vendor would describe it.
 * Built only from what the vendor can already see: their invite, their own
 * offers, SML's counters to them and their own threads' outcomes.
 */
function lastVendorActivity(invitedAt: Date, threads: InboxThread[]) {
  type Activity = { at: Date; text: string; by: "vendor" | "sml" | "system" };
  const events: Activity[] = [{ at: invitedAt, text: "RFQ received", by: "system" }];
  for (const thread of threads) {
    for (const quote of thread.quotations) {
      const value = RUPEES.format(Number(quote.totalQuotedValue));
      events.push(
        quote.offeredBy === OfferParty.SML
          ? { at: quote.submittedAt, text: `SML countered ${value}`, by: "sml" }
          : quote.version > 1
            ? { at: quote.submittedAt, text: `You revised to ${value}`, by: "vendor" }
            : { at: quote.submittedAt, text: `You quoted ${value}`, by: "vendor" },
      );
    }
    if (thread.status === ThreadStatus.AWARDED) {
      events.push({ at: thread.updatedAt, text: "Awarded to you", by: "sml" });
    } else if (thread.status === ThreadStatus.VENDOR_ACCEPTED) {
      events.push({ at: thread.updatedAt, text: "You accepted the counter", by: "vendor" });
    } else if (thread.status === ThreadStatus.CLOSED) {
      const at = thread.closedAt ?? thread.updatedAt;
      const reason = thread.closedReason;
      events.push(
        reason === ThreadClosedReason.WITHDRAWN_BY_VENDOR
          ? { at, text: "You withdrew", by: "vendor" }
          : reason === ThreadClosedReason.DECLINED_BY_VENDOR
            ? { at, text: "You declined", by: "vendor" }
            : reason === ThreadClosedReason.RFQ_CANCELLED
              ? { at, text: "RFQ cancelled", by: "system" }
              : reason === ThreadClosedReason.RFQ_EXPIRED
                ? { at, text: "RFQ expired — start date passed", by: "system" }
                : { at, text: "Not selected", by: "sml" },
      );
    }
  }
  const newest = events.reduce((a, b) => (b.at >= a.at ? b : a));
  return { at: newest.at.toISOString(), text: newest.text, by: newest.by };
}

/**
 * What the vendor owes on this RFQ: the thread to open first, how many of its
 * waiting threads are answering an SML counter, and since when the oldest one
 * has been waiting. Quotations arrive newest first.
 */
function vendorWaitFacts(threads: (InboxThread & { id: string; createdAt: Date })[]) {
  // List order is preserved for the action thread: Quote now opens the first
  // pending crane in the order the RFQ lists its cranes, not the oldest wait.
  const waiting = threads
    .filter((thread) => thread.status === ThreadStatus.WAITING_FOR_VENDOR)
    .map((thread) => {
      const newest = thread.quotations[0];
      return {
        id: thread.id,
        counter: newest?.offeredBy === OfferParty.SML,
        since: newest?.submittedAt ?? thread.createdAt,
      };
    });
  const oldest = [...waiting].sort((a, b) => a.since.getTime() - b.since.getTime())[0];
  return {
    actionThreadId: waiting[0]?.id ?? null,
    pendingCounterCount: waiting.filter((entry) => entry.counter).length,
    waitingSince: oldest?.since.toISOString() ?? null,
  };
}

/**
 * The vendor's RFQ list.
 *
 * Reads recipient rows for the caller's vendor only, newest dispatch first,
 * then folds in the vendor's quote threads on each RFQ. Threads carry the
 * status and offer history; there is no deadline to sort by any more.
 */
export async function listVendorRfqs(rawQuery: unknown, actor: Actor) {
  assertVendor(actor);
  const vendorId = requireVendorId(actor);
  const query: VendorInboxQuery = vendorInboxQuerySchema.parse(rawQuery ?? {});

  const recipients = await prisma.rfqVendorRecipient.findMany({
    where: {
      vendorId,
      ...(query.search
        ? {
            rfq: {
              OR: [
                { rfqNumber: { contains: query.search, mode: "insensitive" } },
                { enquiryNo: { contains: query.search, mode: "insensitive" } },
                { siteLocation: { contains: query.search, mode: "insensitive" } },
              ],
            },
          }
        : {}),
    },
    select: RECIPIENT_SELECT,
    orderBy: { rfq: { createdAt: "desc" } },
  });

  const rfqIds = recipients.map((recipient) => recipient.rfq.id);
  const threads = await prisma.quoteThread.findMany({
    where: { rfqId: { in: rfqIds }, vendorId },
    // Same order as the RFQ detail's crane list (listThreads): type code, then
    // thread creation. "Quote now" opens the first pending crane in this order.
    orderBy: [{ crane: { typeOfCraneCode: "asc" } }, { createdAt: "asc" }],
    select: {
      id: true,
      rfqId: true,
      status: true,
      createdAt: true,
      closedReason: true,
      closedAt: true,
      updatedAt: true,
      quotations: {
        orderBy: { submittedAt: "desc" },
        select: {
          totalQuotedValue: true,
          submittedAt: true,
          isLatest: true,
          offeredBy: true,
          version: true,
        },
      },
    },
  });
  const fleet = await loadVendorFleetForInbox(vendorId);
  const byRfq = new Map<string, typeof threads>();
  for (const thread of threads) {
    const rows = byRfq.get(thread.rfqId) ?? [];
    rows.push(thread);
    byRfq.set(thread.rfqId, rows);
  }

  return {
    rfqs: recipients.flatMap((recipient) => {
      const rows = byRfq.get(recipient.rfq.id) ?? [];
      if (query.status && !rows.some((row) => row.status === query.status)) return [];
      const latest = rows
        .flatMap((row) => row.quotations.filter((quote) => quote.isLatest))
        .sort((a, b) => b.submittedAt.getTime() - a.submittedAt.getTime())[0];
      return {
        recipientId: recipient.id,
        rfqId: recipient.rfq.id,
        rfqNumber: recipient.rfq.rfqNumber,
        rfqStatus: recipient.rfq.status,
        craneType: recipient.rfq.craneType,
        craneTypeName: recipient.rfq.craneTypeRef.name,
        capacityT: Number(recipient.rfq.capacityT),
        siteLocation: recipient.rfq.siteLocation,
        siteStateCode: recipient.rfq.siteStateCode,
        siteStateName: recipient.rfq.siteState.name,
        requiredStartDate: recipient.rfq.requiredStartDate.toISOString(),
        durationValue: Number(recipient.rfq.durationValue),
        durationUnit: recipient.rfq.durationUnit,
        firstViewedAt: recipient.firstViewedAt?.toISOString() ?? null,
        unread: recipient.firstViewedAt === null,
        quoted: rows.some((row) => row.quotations.length > 0),
        rollupStatus: vendorRfqRollupStatus(
          rows.map((row) => row.status),
          recipient.rfq.status,
        ),
        threadCount: rows.length,
        // No crane tagged yet on an open RFQ: picking one to quote is the action.
        needsMyActionCount:
          rows.length === 0 && recipient.rfq.status === RfqStatus.OPEN
            ? 1
            : rows.filter((row) =>
                row.status === ThreadStatus.WAITING_FOR_VENDOR ||
                row.status === ThreadStatus.WAITING_FOR_SML
              ).length,
        quotationCount: rows.reduce(
          (count, row) => count + row.quotations.filter((quote) => quote.isLatest).length,
          0,
        ),
        latestQuotationTotal: latest ? Number(latest.totalQuotedValue) : null,
        matchingCranes: matchFleet(fleet, {
          craneType: recipient.rfq.craneType,
          capacityT: recipient.rfq.capacityT,
          start: recipient.rfq.requiredStartDate,
          durationValue: Number(recipient.rfq.durationValue),
          durationUnit: recipient.rfq.durationUnit,
        }),
        lastActivity: lastVendorActivity(recipient.createdAt, rows),
        ...vendorWaitFacts(rows),
      };
    }),
  };
}

// ---------------------------------------------------------------------------
// Vendor RFQ detail (brief 7.7)
// ---------------------------------------------------------------------------

/**
 * One RFQ as the vendor sees it, with their own quotations and every version.
 *
 * Opening it records `first_viewed_at` (brief 6.7), which is what the internal
 * tracking screen shows and what makes the unread indicator meaningful. That
 * write happens on the read path deliberately: the alternative is a separate
 * "mark read" call the client could forget.
 *
 * Another vendor's quotations are not merely hidden by the response shape —
 * they were never loaded, because the recipient row is resolved by token first.
 */
const QUOTATION_SELECT = {
  id: true,
  craneId: true,
  version: true,
  isLatest: true,
  rentalRate: true,
  rateBasis: true,
  mobilisationCharges: true,
  demobilisationCharges: true,
  taxBasis: true,
  totalQuotedValue: true,
  calculationNote: true,
  availabilityConfirmed: true,
  availableFrom: true,
  acceptsCommercialTerms: true,
  deviationText: true,
  remarks: true,
  warnings: true,
  submittedAt: true,
  status: true,
  distanceToSiteKm: true,
  distanceMethod: true,
  craneLocationSnapshot: true,
  attachments: { select: { id: true, kind: true, fileName: true } },
  crane: {
    select: {
      id: true,
      serialRegistrationNo: true,
      craneCode: true,
      typeOfCrane: { select: { name: true } },
      capacityT: true,
    },
  },
} satisfies Prisma.QuotationSelect;

type QuotationRow = Prisma.QuotationGetPayload<{
  select: typeof QUOTATION_SELECT;
}>;

/**
 * The statuses that still count as a vendor's live offer. SML's internal review
 * marks do not end the vendor's offer, so a marked quotation can still be
 * revised, withdrawn and counted in the vendor's inbox.
 */
function isVendorLive(status: QuotationStatus): boolean {
  return status === QuotationStatus.SUBMITTED || status === QuotationStatus.REJECTED;
}

export async function getVendorRfqDetail(rfqId: string, actor: Actor) {
  assertVendor(actor);
  const vendorId = requireVendorId(actor);
  const recipient = await prisma.rfqVendorRecipient.findFirst({
    where: { rfqId, vendorId },
    select: RECIPIENT_SELECT,
  });
  if (!recipient) throw AppError.notFound("That RFQ was not sent to you");

  const quotations = await prisma.quotation.findMany({
    where: { rfqId, vendorId },
    select: QUOTATION_SELECT,
    orderBy: [{ craneId: "asc" }, { version: "desc" }],
  });

  const threads = await prisma.quoteThread.findMany({
    where: { rfqId, vendorId },
    select: { status: true },
  });

  if (recipient.firstViewedAt === null) {
    await prisma.rfqVendorRecipient.update({
      where: { id: recipient.id },
      data: { firstViewedAt: new Date() },
    });
    await recordAudit({
      entity: "rfq",
      entityId: rfqId,
      action: "viewed",
      newValue: { vendorId },
      actor: auditActor(actor),
    });
  }

  const rfq = recipient.rfq;
  // A closed RFQ has an outcome the vendor has already been told, so no action
  // exists. There is no deadline any more: thread status decides whose turn it is.
  const locked =
    rfq.status === RfqStatus.AWARDED ||
    rfq.status === RfqStatus.CANCELLED ||
    rfq.status === RfqStatus.EXPIRED;

  // The inbox and the detail header must agree, so both use the same rollup.
  const rollupStatus = vendorRfqRollupStatus(
    threads.map((thread) => thread.status),
    rfq.status,
  );
  const acceptedCount = threads.filter(
    (thread) => thread.status === ThreadStatus.VENDOR_ACCEPTED,
  ).length;

  return {
    rfq: {
      rfqId: rfq.id,
      rfqNumber: rfq.rfqNumber,
      // The RFQ's own status, so the vendor's header reads the same words as
      // the SML side (Open / Awarded / Expired / Cancelled).
      status: rfq.status,
      enquiryNo: rfq.enquiryNo,
      lineNo: rfq.lineNo,
      craneType: rfq.craneType,
      craneTypeName: rfq.craneTypeRef.name,
      capacityT: Number(rfq.capacityT),
      capacityNote: rfq.capacityNote,
      applicationDescription: rfq.applicationDescription,
      loadDescription: rfq.loadDescription,
      mainBoomM: rfq.mainBoomM === null ? null : Number(rfq.mainBoomM),
      jibLengthM: rfq.jibLengthM === null ? null : Number(rfq.jibLengthM),
      liftLoadT: rfq.liftLoadT === null ? null : Number(rfq.liftLoadT),
      liftHeightM: rfq.liftHeightM === null ? null : Number(rfq.liftHeightM),
      workingDaysPerMonth: rfq.workingDaysPerMonth === null ? null : Number(rfq.workingDaysPerMonth),
      craneAgeCriteriaYears: rfq.craneAgeCriteriaYears === null ? null : Number(rfq.craneAgeCriteriaYears),
      workingRadiusM: rfq.workingRadiusM === null ? null : Number(rfq.workingRadiusM),
      fixedJibM: rfq.fixedJibM === null ? null : Number(rfq.fixedJibM),
      luffingJibM: rfq.luffingJibM === null ? null : Number(rfq.luffingJibM),
      windJibM: rfq.windJibM === null ? null : Number(rfq.windJibM),
      startDateTbc: rfq.startDateTbc,
      siteLocation: rfq.siteLocation,
      siteStateCode: rfq.siteStateCode,
      siteStateName: rfq.siteState.name,
      sitePincode: rfq.sitePincode,
      requiredStartDate: rfq.requiredStartDate.toISOString(),
      durationValue: Number(rfq.durationValue),
      durationUnit: rfq.durationUnit,
      configuration: rfq.configuration,
      commercialTerms: {
        otCharges: rfq.otCharges,
        breakdownTerms: rfq.breakdownTerms,
        dieselScope: rfq.dieselScope,
        workingHoursShift: rfq.workingHoursShift,
        accommodationConveyance: rfq.accommodationConveyance,
        paymentTerms: rfq.paymentTerms,
        mobilisationTerms: rfq.mobilisationTerms,
        supportCrane: rfq.supportCrane,
        steelMatsGroundPrep: rfq.steelMatsGroundPrep,
        ehsHrRequirements: rfq.ehsHrRequirements,
        insuranceTerms: rfq.insuranceTerms,
        extensionClause: rfq.extensionClause,
        extra: rfq.commercialTermsExtra,
      },
      smlContact: {
        name: rfq.smlContactName,
        mobile: rfq.smlContactMobile,
        email: rfq.smlContactEmail,
      },
      locked,
      notes: rfq.notes,
      // Cranes SML tagged against this RFQ for this vendor. Empty means untagged:
      // the vendor may quote any crane in its fleet. Tagged is a pointer, not a
      // limit — the fleet picker still lists every crane.
      taggedCraneIds: taggedCraneIdsOf(recipient.candidateSnapshot),
    },
    response: {
      rollupStatus,
      quoted: threads.length > 0 && quotations.length > 0,
      threadCount: threads.length,
      acceptedCount,
      needsMyActionCount: threads.filter(
        (thread) =>
          thread.status === ThreadStatus.WAITING_FOR_VENDOR ||
          thread.status === ThreadStatus.WAITING_FOR_SML
      ).length,
      awaitingVendorCount: threads.filter(
        (thread) => thread.status === ThreadStatus.WAITING_FOR_VENDOR
      ).length,
      // A quoted RFQ stays open for other cranes in the vendor's fleet.
      canRespond: !locked,
    },
    // Every version, newest first, per crane series (brief 6.7: "all versions
    // stay in history").
    quotations: quotations.map((q: QuotationRow, index: number) => ({
      quotationId: q.id,
      craneId: q.craneId,
      craneLabel: `${q.crane.craneCode} · ${q.crane.typeOfCrane.name} ${formatCapacityT(q.crane.capacityT)} — ${q.crane.serialRegistrationNo}`,
      version: q.version,
      isLatest: q.isLatest,
      rentalRate: Number(q.rentalRate),
      rateBasis: q.rateBasis,
      mobilisationCharges: Number(q.mobilisationCharges),
      demobilisationCharges: Number(q.demobilisationCharges),
      taxBasis: q.taxBasis,
      totalQuotedValue: Number(q.totalQuotedValue),
      calculationNote: q.calculationNote,
      availabilityConfirmed: q.availabilityConfirmed,
      availableFrom: q.availableFrom?.toISOString() ?? null,
      acceptsCommercialTerms: q.acceptsCommercialTerms,
      deviationText: q.deviationText,
      remarks: q.remarks,
      warnings: (q.warnings ?? []) as Array<{ code: string; message: string }>,
      submittedAt: q.submittedAt.toISOString(),
      status: q.status,
      distanceToSiteKm:
        q.distanceToSiteKm === null ? null : Number(q.distanceToSiteKm),
      distanceMethod: q.distanceMethod,
      // Locked quotations are read-only, and so is anything on an expired RFQ.
      //
      // "Latest" is the first row of its crane's series — the rows arrive ordered
      // by crane then version descending — rather than the isLatest flag, because
      // withdrawal clears that flag on the row it withdraws. A withdrawn series
      // head stays editable so the vendor can revive it, which is the only way
      // back once `submit` refuses a second quote for the same crane.
      editable:
        index === quotations.findIndex((other) => other.craneId === q.craneId) &&
        (isVendorLive(q.status) ||
          q.status === QuotationStatus.WITHDRAWN) &&
        !locked,
    })),
  };
}

// ---------------------------------------------------------------------------
// Submitting (brief 6.7)
// ---------------------------------------------------------------------------

/**
 * Submits a quotation.
 *
 * The version number starts at 1 and is only ever that here — a second
 * submission for the same crane is a revision, handled below, so a duplicate
 * submit cannot silently overwrite or duplicate.
 *
 * Two things happen that the vendor cannot see and sales depends on: the RFQ
 * rolls up to Quotes Received on the first quotation, and the creator is emailed.
 */
export async function submitQuotation(
  rfqId: string,
  raw: unknown,
  actor: Actor,
  file: ValidatedUpload | null = null,
) {
  assertVendor(actor);
  const vendorId = requireVendorId(actor);
  const recipient = await loadRecipient(rfqId, actor);
  assertOpen(recipient);

  const input: SubmitQuotationInput = submitQuotationSchema.parse(raw);
  assertRateLimits(input.rentalRate, input.rateBasis, await getSettings());
  const crane = await loadQuotingCrane(input.craneId, actor);
  const thread = await prisma.quoteThread.findUnique({
    where: {
      rfqId_vendorId_craneId: { rfqId, vendorId, craneId: crane.id },
    },
    select: { id: true },
  });
  if (!thread) {
    throw AppError.notFound("There is no quote for this crane on this RFQ");
  }
  await assertCraneQuotable(crane, recipient.rfq);
  assertAvailability(recipient.rfq, input);
  assertLoadChart(
    crane,
    await seriesHasLoadChart(rfqId, vendorId, crane.id),
    file,
  );

  // A vendor quoting the same crane twice by accident is a double submission, not
  // a revision: revisions go through reviseQuotation, which records the history.
  const existing = await prisma.quotation.findFirst({
    where: { rfqId, vendorId, craneId: crane.id },
    select: { id: true },
  });
  if (existing) {
    throw AppError.conflict(
      "You have already quoted this crane. Revise the existing quotation instead.",
    );
  }

  const rfq = recipient.rfq;
  const { rentalCharge, total, note } = calculateTotal({
    rentalRate: input.rentalRate,
    rateBasis: input.rateBasis,
    durationValue: Number(rfq.durationValue),
    durationUnit: rfq.durationUnit,
    mobilisationCharges: input.mobilisationCharges,
    demobilisationCharges: input.demobilisationCharges,
    dayBasis: await dayBasisFor(rfq),
  });

  const warnings = computeWarnings(rfq, crane);
  const distance = await distanceToSite(rfq, crane);

  // Saved before the row so the attachment can reference it, and removed again if
  // the database write fails: an orphaned file is untidy, but a quotation that
  // claims a load chart it does not have would be a lie in the comparison screen.
  const storedChart =
    file === null
      ? null
      : await storage().save(file.buffer, {
          fileName: file.fileName,
          mimeType: file.mimeType,
          scope: `vendors/${vendorId}/rfqs/${rfqId}`,
        });

  let quotation;
  try {
    quotation = await prisma.quotation.create({
      data: {
        rfqId,
        vendorId,
        craneId: crane.id,
        threadId: thread.id,
        version: 1,
        isLatest: true,
        rentalRate: input.rentalRate,
        rateBasis: input.rateBasis,
        mobilisationCharges: input.mobilisationCharges,
        demobilisationCharges: input.demobilisationCharges,
        taxBasis: input.taxBasis,
        totalQuotedValue: total,
        calculationNote: note,
        availabilityConfirmed: true,
        availableFrom: input.availableFrom,
        acceptsCommercialTerms: input.acceptsCommercialTerms,
        deviationText: input.deviationText,
        remarks: input.remarks,
        warnings: warnings as unknown as Prisma.InputJsonValue,
        craneLocationSnapshot: craneSnapshot(
          crane,
        ) as unknown as Prisma.InputJsonValue,
        distanceToSiteKm: distance?.km ?? null,
        distanceMethod:
          (distance?.method as DistanceMethod | undefined) ?? null,
        ...(storedChart === null
          ? {}
          : {
              attachments: {
                create: {
                  kind: AttachmentKind.LOAD_CHART,
                  fileRef: storedChart.fileRef,
                  fileName: storedChart.fileName,
                  mimeType: storedChart.mimeType,
                  sizeBytes: storedChart.sizeBytes,
                },
              },
            }),
      },
      select: { id: true, version: true, totalQuotedValue: true },
    });
  } catch (error) {
    if (storedChart !== null) {
      try {
        await storage().remove(storedChart.fileRef);
      } catch (cleanupError) {
        console.error(
          "[quotation] orphaned load chart could not be removed",
          cleanupError,
        );
      }
    }
    throw error;
  }

  await markResponded(recipient.id, actor);
  await rollUpToQuotesReceived(rfq.id);
  // P1: the first quotation on an RFQ raised from an enquiry item advances that
  // line's trail to Quotes Received. The vendor actor is not an SML user, so the
  // trail records it without an actor rather than attributing it to the vendor.
  if (rfq.enquiryLineId) {
    await onQuotesReceived(rfq.enquiryLineId, null);
  }
  await notifyVendorOfReceipt(recipient, quotation.id, "submitted");
  await notifyCreatorOfQuotation(
    rfq,
    recipient,
    quotation.version,
    crane,
    total,
    distance,
    warnings,
  );

  await recordAudit({
    entity: "quotation",
    entityId: quotation.id,
    action: "submit",
    newValue: {
      rfqNumber: rfq.rfqNumber,
      craneId: crane.id,
      version: 1,
      totalQuotedValue: total,
      warnings: warnings.map((w) => w.code),
    },
    actor: auditActor(actor),
  });

  return {
    quotation: {
      quotationId: quotation.id,
      version: quotation.version,
      totalQuotedValue: total,
      rentalCharge,
      calculationNote: note,
      warnings,
      distanceKm: distance?.km ?? null,
      distanceMethod: distance?.method ?? null,
      distanceApproximate: distance?.approximate ?? false,
    },
  };
}

/**
 * P6: creates a quotation from an email or WhatsApp reply.
 *
 * The vendor never sees this path, so the ownership checks that protect the
 * portal submission are re-applied here rather than trusting the parser. The
 * caller decides whether the reply had enough fields to be converted; this
 * function only refuses a quotation that would be invalid (missing crane,
 * unavailable crane, unanswered availability).
 *
 * A later reply for the same crane becomes a new version, exactly like a portal
 * revision, so the comparison screen keeps reading the latest row and the older
 * price stays in history.
 */
export interface InboundQuotationInput {
  rfqId: string;
  vendorId: string;
  craneId: string;
  rentalRate: number;
  rateBasis: RateBasis;
  mobilisationCharges?: number;
  demobilisationCharges?: number;
  taxBasis?: TaxBasisOfQuotation;
  availabilityConfirmed: boolean;
  availableFrom?: Date | null;
  acceptsCommercialTerms: boolean;
  deviationText?: string | null;
  remarks?: string | null;
  source: QuoteSource;
  attachments?: Array<{
    fileRef: string;
    fileName: string;
    mimeType: string | null;
    sizeBytes: number | null;
  }>;
}

export async function createQuotationFromReply(
  input: InboundQuotationInput,
  actor: Actor | null,
): Promise<{ quotationId: string; version: number; totalQuotedValue: number }> {
  const recipient = await prisma.rfqVendorRecipient.findUnique({
    where: { rfqId_vendorId: { rfqId: input.rfqId, vendorId: input.vendorId } },
    select: RECIPIENT_SELECT,
  });
  if (!recipient) {
    throw AppError.badRequest("That vendor was not sent this RFQ");
  }

  const crane = await prisma.crane.findFirst({
    where: { id: input.craneId, vendorId: input.vendorId },
    select: CRANE_SELECT,
  });
  if (!crane) throw AppError.badRequest("That crane is not in the vendor's fleet");

  // An emailed/WhatsApp offer cannot be sent back to a form: status findings become warnings.
  await assertCraneQuotable(crane, recipient.rfq, { enforceStatusRules: false });
  assertAvailability(recipient.rfq, input);

  const latest = await prisma.quotation.aggregate({
    where: { rfqId: input.rfqId, vendorId: input.vendorId, craneId: input.craneId },
    _max: { version: true },
  });
  const version = (latest._max.version ?? 0) + 1;

  const { total, note } = calculateTotal({
    rentalRate: input.rentalRate,
    rateBasis: input.rateBasis,
    durationValue: Number(recipient.rfq.durationValue),
    durationUnit: recipient.rfq.durationUnit,
    mobilisationCharges: input.mobilisationCharges ?? 0,
    demobilisationCharges: input.demobilisationCharges ?? 0,
    dayBasis: await dayBasisFor(recipient.rfq),
  });

  const warnings = computeWarnings(recipient.rfq, crane);
  const distance = await distanceToSite(recipient.rfq, crane);

  const thread = await prisma.quoteThread.upsert({
    where: {
      rfqId_vendorId_craneId: {
        rfqId: input.rfqId,
        vendorId: input.vendorId,
        craneId: input.craneId,
      },
    },
    create: {
      id: createHash("md5")
        .update(`quote-thread:${input.rfqId}:${input.vendorId}:${input.craneId}`)
        .digest("hex"),
      rfqId: input.rfqId,
      vendorId: input.vendorId,
      craneId: input.craneId,
      status: ThreadStatus.WAITING_FOR_SML,
      version,
    },
    update: {},
  });

  const quotation = await prisma.$transaction(async (tx) => {
    if (version > 1) {
      await tx.quotation.updateMany({
        where: {
          rfqId: input.rfqId,
          vendorId: input.vendorId,
          craneId: input.craneId,
          isLatest: true,
        },
        data: { isLatest: false },
      });
    }

    const created = await tx.quotation.create({
      data: {
        rfqId: input.rfqId,
        vendorId: input.vendorId,
        craneId: input.craneId,
        threadId: thread.id,
        offeredBy: OfferParty.VENDOR,
        version,
        isLatest: true,
        rentalRate: input.rentalRate,
        rateBasis: input.rateBasis,
        mobilisationCharges: input.mobilisationCharges ?? 0,
        demobilisationCharges: input.demobilisationCharges ?? 0,
        taxBasis: input.taxBasis ?? TaxBasisOfQuotation.EXCLUSIVE_OF_GST,
        totalQuotedValue: total,
        calculationNote: note,
        availabilityConfirmed: input.availabilityConfirmed,
        availableFrom: input.availableFrom ?? null,
        acceptsCommercialTerms: input.acceptsCommercialTerms,
        deviationText: input.deviationText ?? null,
        remarks: input.remarks ?? null,
        warnings: warnings as unknown as Prisma.InputJsonValue,
        craneLocationSnapshot: craneSnapshot(crane) as unknown as Prisma.InputJsonValue,
        distanceToSiteKm: distance?.km ?? null,
        distanceMethod: (distance?.method as DistanceMethod | undefined) ?? null,
        source: input.source,
        ...(input.attachments?.length
          ? {
              attachments: {
                create: input.attachments.map((attachment) => ({
                  kind: AttachmentKind.OTHER,
                  fileRef: attachment.fileRef,
                  fileName: attachment.fileName,
                  mimeType: attachment.mimeType,
                  sizeBytes: attachment.sizeBytes,
                })),
              },
            }
          : {}),
      },
      select: { id: true, version: true },
    });
    await tx.quoteThread.update({
      where: { id: thread.id },
      data: { status: ThreadStatus.WAITING_FOR_SML, version },
    });
    return created;
  });

  await markResponded(recipient.id, actor);
  await rollUpToQuotesReceived(input.rfqId);
  if (recipient.rfq.enquiryLineId) {
    await onQuotesReceived(recipient.rfq.enquiryLineId, null);
  }
  await notifyCreatorOfQuotation(
    recipient.rfq,
    recipient,
    quotation.version,
    crane,
    total,
    distance,
    warnings,
  ).catch((error) => console.error("[quotation] inbound creator notification failed", error));

  await recordAudit({
    entity: "quotation",
    entityId: quotation.id,
    action: "inbound_capture",
    newValue: {
      rfqNumber: recipient.rfq.rfqNumber,
      craneId: crane.id,
      version: quotation.version,
      totalQuotedValue: total,
      source: input.source,
    },
    actor: actor ? auditActor(actor) : null,
  });

  return {
    quotationId: quotation.id,
    version: quotation.version,
    totalQuotedValue: total,
  };
}

/**
 * Marks the recipient as having responded.
 *
 * `QUOTED` is kept even if every quotation is later withdrawn, because the vendor
 * did answer and the tracking screen can still distinguish "quoted then withdrew"
 * from "never replied" — two different conversations with a customer.
 */
async function markResponded(_recipientId: string, _actor: Actor | null): Promise<void> {
  // Thread status now carries the reply state; there is no recipient flag to set.
}

/**
 * The RFQ is already OPEN when it is dispatched. The old reply roll-up is gone:
 * thread status, not the RFQ header, says which vendor owes the next action.
 */
async function rollUpToQuotesReceived(rfqId: string): Promise<void> {
  const moved = await prisma.rfq.updateMany({
    where: { id: rfqId, status: RfqStatus.DRAFT },
    data: { status: RfqStatus.OPEN },
  });
  if (moved.count > 0) {
    await recordAudit({
      entity: "rfq",
      entityId: rfqId,
      action: "status_change",
      oldValue: { status: RfqStatus.DRAFT },
      newValue: { status: RfqStatus.OPEN, reason: "First quotation received" },
    });
  }
}

/**
 * The vendor's own receipt for a submission, revision or withdrawal (brief 7.4's
 * "Quotation receipt").
 *
 * Sent to the addresses the RFQ was actually dispatched to, not to a profile
 * email, because those are the inboxes that received the enquiry. A failed send
 * is logged and swallowed: the version is already stored and the portal shows
 * the history, so an SMTP outage must not fail the vendor's request.
 */
async function notifyVendorOfReceipt(
  recipient: RecipientRow,
  quotationId: string,
  action: "submitted" | "revised" | "withdrawn",
): Promise<void> {
  if (recipient.emails.length === 0) return;

  // Re-read rather than passed in: submission already has the values in hand,
  // withdrawal does not, and one query is cheaper than threading seven fields
  // through two call sites to save it. Scoped by vendor id as well as id.
  const quotation = await prisma.quotation.findFirst({
    where: { id: quotationId, vendorId: recipient.vendorId },
    select: {
      threadId: true,
      version: true,
      rentalRate: true,
      rateBasis: true,
      mobilisationCharges: true,
      demobilisationCharges: true,
      taxBasis: true,
      totalQuotedValue: true,
      calculationNote: true,
      crane: {
        select: {
          serialRegistrationNo: true,
          craneCode: true,
          typeOfCrane: { select: { name: true } },
          capacityT: true,
        },
      },
    },
  });
  if (!quotation) return;

  const portalBase = env.appUrl;
  await sendTemplate({
    to: recipient.emails[0],
    cc: recipient.emails.slice(1),
    template: "quotation_receipt",
    entity: "quotation",
    entityId: recipient.rfq.id,
    vars: {
      rfqNumber: recipient.rfq.rfqNumber,
      action,
      vendorName: await vendorNameOf(recipient.vendorId),
      craneLabel: `${quotation.crane.craneCode} · ${quotation.crane.typeOfCrane.name} ${formatCapacityT(quotation.crane.capacityT)} — ${quotation.crane.serialRegistrationNo}`,
      version: String(quotation.version),
      rentalRate: emailAmount(Number(quotation.rentalRate)),
      rateBasis: rateBasisLabel(quotation.rateBasis),
      mobilisationCharges: emailAmount(Number(quotation.mobilisationCharges)),
      demobilisationCharges: emailAmount(Number(quotation.demobilisationCharges)),
      taxBasis: taxBasisLabel(quotation.taxBasis),
      totalQuotedValue: emailAmount(Number(quotation.totalQuotedValue)),
      calculationNote: quotation.calculationNote ?? "",
      rfqUrl: `${portalBase}/app/rfqs/${recipient.rfq.id}`,
      threadUrl: `${portalBase}/app/rfqs/${recipient.rfq.id}/threads/${quotation.threadId}`,
    },
  }).catch((err) => console.error("[quotation] vendor receipt failed", err));
}

function rateBasisLabel(basis: RateBasis): string {
  return basis === RateBasis.PER_MONTH ? "month" : "day";
}

function taxBasisLabel(basis: string): string {
  return basis === "INCLUSIVE_OF_GST" ? "Inclusive of GST" : "Exclusive of GST";
}

/** The sales user who created the RFQ, if they are still an active user. */
export async function creatorEmailOf(rfqId: string): Promise<string | null> {
  const rfq = await prisma.rfq.findUnique({
    where: { id: rfqId },
    select: { createdBy: { select: { email: true, isActive: true } } },
  });
  if (!rfq?.createdBy.isActive) return null;
  return rfq.createdBy.email;
}

export async function notifyCreatorOfQuotation(
  rfq: RecipientRow["rfq"],
  recipient: { vendorId: string },
  version: number,
  crane: QuotingCrane,
  total: number,
  distance: Awaited<ReturnType<typeof distanceToSite>>,
  warnings: Array<{ code: string; message: string }>,
): Promise<void> {
  // The internal user who raised the RFQ, not the customer's contact address:
  // a quotation carries this vendor's price, which must never reach the customer
  // by email. No address means no email, not a failed send — the quotation is
  // already stored and the tracking screen already shows it.
  const to = await creatorEmailOf(rfq.id);
  if (!to) return;

  const portalBase = env.appUrl;
  const distanceText =
    distance === null
      ? "Not available (no map pin)"
      : emailDistance(distance.km, distance.approximate);

  await sendTemplate({
    to,
    template: "quotation_received",
    entity: "rfq",
    entityId: rfq.id,
    vars: {
      rfqNumber: rfq.rfqNumber,
      vendorName: await vendorNameOf(recipient.vendorId),
      craneLabel: craneLabel(crane),
      totalQuotedValue: emailAmount(total),
      distanceText,
      version: String(version),
      warningsBlock: warningsBlock(warnings),
      rfqUrl: `${portalBase}/app/rfqs/${rfq.id}`,
    },
  }).catch((err) =>
    console.error("[quotation] creator notification failed", err),
  );
}

/** Warnings as a pre-rendered text block. */
function warningsBlock(
  warnings: Array<{ code: string; message: string }>,
): Raw {
  if (warnings.length === 0) {
    return new Raw("No advisories on this quotation.");
  }
  return new Raw(
    `Advisories for your review:\n${warnings.map((w) => `- ${w.message}`).join("\n")}`,
  );
}

async function vendorNameOf(vendorId: string): Promise<string> {
  const vendor = await prisma.vendor.findUnique({
    where: { id: vendorId },
    select: { name: true },
  });
  return vendor?.name ?? "The vendor";
}

// ---------------------------------------------------------------------------
// Revising and withdrawing (brief 6.7)
// ---------------------------------------------------------------------------

/**
 * Revises a quotation by adding a version.
 *
 * The previous version is kept and marked `isLatest: false` rather than updated,
 * because brief 6.7 requires every version in history and "the latest counts" is
 * about which row to compare, not a licence to erase what was said before.
 *
 * Ownership and the deadline are both re-checked: a revision is a new act by the
 * vendor, and it happens after the original submission, often much later.
 */
export async function reviseQuotation(
  quotationId: string,
  raw: unknown,
  actor: Actor,
  file: ValidatedUpload | null = null,
) {
  assertVendor(actor);

  // Ownership before validation: a request for someone else's quotation is a 404
  // whatever it contains, and there is no reason to parse a body for a row the
  // caller is not allowed to touch.
  const existing = await loadOwnQuotation(quotationId, actor);
  const input: ReviseQuotationInput = reviseQuotationSchema.parse(raw);

  const recipient = await loadRecipient(existing.rfqId, actor);
  assertOpen(recipient);
  assertAvailability(recipient.rfq, input);

  // A thread in WAITING_FOR_SML means an offer is already on the table: the
  // vendor updates that offer through the thread endpoint, not by forking a new
  // quotation series here.
  const thread = await prisma.quoteThread.findUnique({
    where: { id: existing.threadId },
    select: { id: true, status: true },
  });
  if (thread?.status === ThreadStatus.VENDOR_ACCEPTED) {
    throw AppError.conflict(
      "This counter was accepted and is with SML for the final award decision.",
    );
  }
  if (thread?.status === ThreadStatus.WAITING_FOR_SML) {
    throw AppError.conflict("Update your offer on the crane quote instead.");
  }

  // A withdrawn latest version may be revised, and that is the only way back.
  // `submitQuotation` refuses a second quote for a crane that already has one —
  // correctly, since a double submission is not a revision — so if withdrawal
  // also refused a revision, retracting an offer would lock that crane out of the
  // RFQ for good. Reviving through a new version keeps the withdrawn one in
  // history, which is what "all versions stay in history" (brief 6.7) asks for.
  if (!isVendorLive(existing.status) && existing.status !== QuotationStatus.WITHDRAWN) {
    throw AppError.conflict(
      `This quotation is ${existing.status.toLowerCase().replace(/_/g, " ")} and can no longer be revised.`,
    );
  }
  // "Latest" is asked of the database rather than read off the isLatest flag,
  // because withdrawal clears that flag on the row it withdraws. Trusting it here
  // would make a withdrawn version permanently unrevisable, and a stale flag would
  // equally let a superseded version be revised.
  const superseded = await prisma.quotation.findFirst({
    where: {
      rfqId: existing.rfqId,
      vendorId: existing.vendorId,
      craneId: existing.craneId,
      version: { gt: existing.version },
    },
    select: { id: true },
  });
  if (superseded) {
    throw AppError.conflict("Only the latest version can be revised");
  }

  // Re-checked, not assumed from the first submission: a crane booked or sent to
  // maintenance in the meantime must not collect a second version of a price.
  const crane = await loadQuotingCrane(existing.craneId, actor);
  await assertCraneQuotable(crane, recipient.rfq);
  assertLoadChart(
    crane,
    await seriesHasLoadChart(
      existing.rfqId,
      existing.vendorId,
      existing.craneId,
    ),
    file,
  );

  const rfq = recipient.rfq;
  const { rentalCharge, total, note } = calculateTotal({
    rentalRate: input.rentalRate,
    rateBasis: input.rateBasis,
    durationValue: Number(rfq.durationValue),
    durationUnit: rfq.durationUnit,
    mobilisationCharges: input.mobilisationCharges,
    demobilisationCharges: input.demobilisationCharges,
    dayBasis: await dayBasisFor(rfq),
  });

  const warnings = computeWarnings(rfq, crane);
  const distance = await distanceToSite(rfq, crane);
  const nextVersion = existing.version + 1;

  const storedChart =
    file === null
      ? null
      : await storage().save(file.buffer, {
          fileName: file.fileName,
          mimeType: file.mimeType,
          scope: `vendors/${existing.vendorId}/rfqs/${existing.rfqId}`,
        });

  let quotation;
  try {
    quotation = await prisma.$transaction(async (tx) => {
      // The unique index on (rfqId, vendorId, craneId, version) is what actually
      // prevents two concurrent revisions claiming the same number; this makes the
      // intent explicit and keeps the old row's isLatest honest.
      await tx.quotation.update({
        where: { id: existing.id },
        data: { isLatest: false },
      });
      return tx.quotation.create({
        data: {
          rfqId: existing.rfqId,
          vendorId: existing.vendorId,
          craneId: existing.craneId,
          threadId: existing.threadId,
          version: nextVersion,
          isLatest: true,
          rentalRate: input.rentalRate,
          rateBasis: input.rateBasis,
          mobilisationCharges: input.mobilisationCharges,
          demobilisationCharges: input.demobilisationCharges,
          taxBasis: input.taxBasis,
          totalQuotedValue: total,
          calculationNote: note,
          availabilityConfirmed: true,
          availableFrom: input.availableFrom,
          acceptsCommercialTerms: input.acceptsCommercialTerms,
          deviationText: input.deviationText,
          remarks: input.remarks,
          warnings: warnings as unknown as Prisma.InputJsonValue,
          craneLocationSnapshot: craneSnapshot(
            crane,
          ) as unknown as Prisma.InputJsonValue,
          distanceToSiteKm: distance?.km ?? null,
          distanceMethod:
            (distance?.method as DistanceMethod | undefined) ?? null,
          ...(storedChart === null
            ? {}
            : {
                attachments: {
                  create: {
                    kind: AttachmentKind.LOAD_CHART,
                    fileRef: storedChart.fileRef,
                    fileName: storedChart.fileName,
                    mimeType: storedChart.mimeType,
                    sizeBytes: storedChart.sizeBytes,
                  },
                },
              }),
        },
        select: { id: true, version: true },
      });
    });
  } catch (error) {
    if (storedChart !== null) {
      try {
        await storage().remove(storedChart.fileRef);
      } catch (cleanupError) {
        console.error(
          "[quotation] orphaned load chart could not be removed",
          cleanupError,
        );
      }
    }
    throw error;
  }

  await notifyVendorOfReceipt(recipient, quotation.id, "revised");
  await notifyCreatorOfQuotation(
    rfq,
    recipient,
    quotation.version,
    crane,
    total,
    distance,
    warnings,
  );

  await recordAudit({
    entity: "quotation",
    entityId: quotation.id,
    action: "revise",
    oldValue: {
      version: existing.version,
      totalQuotedValue: Number(existing.totalQuotedValue),
    },
    newValue: { version: quotation.version, totalQuotedValue: total },
    actor: auditActor(actor),
  });

  return {
    quotation: {
      quotationId: quotation.id,
      version: quotation.version,
      totalQuotedValue: total,
      rentalCharge,
      calculationNote: note,
      warnings,
    },
  };
}

/**
 * Withdraws the latest version of a quotation.
 *
 * The row is kept and marked withdrawn rather than deleted: brief 6.7 keeps all
 * versions in history, and a withdrawn quotation that had been shown to a
 * customer must remain visible to sales. The previous version does *not* come
 * back — the vendor withdrew, not rolled back.
 */
export async function withdrawQuotation(
  quotationId: string,
  raw: unknown,
  actor: Actor,
) {
  assertVendor(actor);

  // Ownership before validation, for the same reason as reviseQuotation.
  const existing = await loadOwnQuotation(quotationId, actor);
  const input = withdrawQuotationSchema.parse(raw ?? {});

  const recipient = await loadRecipient(existing.rfqId, actor);
  assertOpen(recipient);

  if (!existing.isLatest || !isVendorLive(existing.status)) {
    throw AppError.conflict("Only your latest live quotation can be withdrawn");
  }

  const withdrawn = await prisma.quotation.update({
    where: { id: quotationId },
    data: { status: QuotationStatus.WITHDRAWN, isLatest: false },
    select: { id: true, version: true },
  });

  // Withdrawing the latest offer closes its quote thread.
  await prisma.quoteThread.update({
    where: { id: existing.threadId },
    data: {
      status: ThreadStatus.CLOSED,
      closedReason: ThreadClosedReason.WITHDRAWN_BY_VENDOR,
      closedAt: new Date(),
      version: { increment: 1 },
    },
  });

  // The reason has no column of its own — there is nowhere on the quotation for
  // it — so it is kept in the audit trail, which is where "why did this vendor
  // pull out" belongs anyway.
  await recordAudit({
    entity: "quotation",
    entityId: quotationId,
    action: "withdraw",
    oldValue: { version: existing.version, status: existing.status },
    newValue: {
      version: withdrawn.version,
      status: QuotationStatus.WITHDRAWN,
      reason: input.reason ?? null,
    },
    actor: auditActor(actor),
  });

  await notifyVendorOfReceipt(recipient, quotationId, "withdrawn");

  return { withdrawn: true, quotationId, version: withdrawn.version };
}

// ---------------------------------------------------------------------------
// Internal comparison marks (P3, BPD 6.15)
// ---------------------------------------------------------------------------

/** The comparison surface is internal: the CR team and admins, never a vendor. */
function assertInternal(actor: Actor): void {
  if (actor.role !== "admin_user" && actor.role !== "sales_user") {
    throw AppError.forbidden("Only the CR team can review quotations");
  }
}

/**
 * Marks a comparable quotation Rejected (BPD 6.15).
 *
 * This is still a **mark, not an award**: it records a CR user's opinion of a
 * price so the comparison screen can show it. The final outcomes — `AWARDED`
 * and the award's own rejection of the other quotes — are unreachable here and
 * belong to `awardQuotation` alone, so
 * there is exactly one path to finalising a vendor.
 *
 * Only the latest version of a live quotation can be marked: a superseded or
 * withdrawn row has already been superseded in the vendor's own history, and a
 * closed RFQ already has an outcome. A rejection is final: the controller also
 * closes the quote's negotiation, so a rejected quote cannot be marked again or
 * awarded.
 *
 * The reason code is checked against the admin's master list **when that list is
 * non-empty**, so the codes are enforced once configured and the flow still works
 * while an admin is still filling the list in.
 */
export async function markQuotation(
  rfqId: string,
  quotationId: string,
  raw: unknown,
  actor: Actor,
) {
  assertInternal(actor);
  const input: QuotationMarkInput = quotationMarkSchema.parse(raw ?? {});

  const quotation = await prisma.quotation.findFirst({
    where: { id: quotationId, rfqId },
    select: {
      id: true,
      rfqId: true,
      vendorId: true,
      craneId: true,
      version: true,
      isLatest: true,
      status: true,
      threadId: true,
      rfq: { select: { status: true, enquiryLineId: true } },
    },
  });
  if (!quotation) throw AppError.notFound("That quotation was not found");

  if (!quotation.isLatest) {
    throw AppError.conflict(
      `This quotation is version ${quotation.version}; only the latest version can be marked.`,
    );
  }
  if (quotation.status === QuotationStatus.WITHDRAWN) {
    throw AppError.conflict("This quotation was withdrawn and cannot be marked");
  }
  if (quotation.status === QuotationStatus.AWARDED) {
    throw AppError.conflict("This quotation has already been awarded and cannot be re-marked");
  }
  if (quotation.status === QuotationStatus.REJECTED) {
    throw AppError.conflict("This quotation has already been rejected");
  }
  if (quotation.rfq.status === RfqStatus.AWARDED) {
    throw AppError.conflict("This RFQ has already been finalised");
  }
  if (quotation.rfq.status === RfqStatus.CANCELLED) {
    throw AppError.conflict("This RFQ was cancelled and cannot be marked");
  }

  // The code list is the source of truth once an admin has filled it in. An
  // empty list means "not configured yet", not "no code is allowed".
  if (input.reasonCode !== null) {
    const lists = await getMasterLists();
    const codes = lists.QUOTATION_MARK_REASON_CODES;
    const known = codes.some(
      (code) => code.toLowerCase() === input.reasonCode?.toLowerCase(),
    );
    if (codes.length > 0 && !known) {
      throw AppError.badRequest(
        `"${input.reasonCode}" is not one of the configured reason codes`,
      );
    }
  }

  const updated = await prisma.quotation.update({
    where: { id: quotationId },
    data: {
      status: input.status,
      statusReasonCode: input.reasonCode,
      statusReasonText: input.reasonText,
      statusChangedAt: new Date(),
      statusChangedById: actor.id,
    },
    select: {
      id: true,
      version: true,
      status: true,
      statusReasonCode: true,
      statusReasonText: true,
      statusChangedAt: true,
    },
  });

  // The first mark on a line moves it to Under Evaluation (BPD 6.5). The trail's
  // forward-only rule means a later mark cannot pull it back.
  if (quotation.rfq.enquiryLineId) {
    await onUnderEvaluation(quotation.rfq.enquiryLineId, actor);
  }

  await recordAudit({
    entity: "quotation",
    entityId: quotationId,
    action: "mark",
    oldValue: { status: quotation.status },
    newValue: {
      status: input.status,
      reasonCode: input.reasonCode,
      reasonText: input.reasonText,
    },
    actor: auditActor(actor),
  });

  return {
    mark: {
      quotationId: quotation.id,
      threadId: quotation.threadId,
      version: quotation.version,
      status: input.status,
      reasonCode: input.reasonCode,
      reasonText: input.reasonText,
      markedAt: new Date().toISOString(),
    },
  };
}

// ---------------------------------------------------------------------------
// History (brief 7.8)
// ---------------------------------------------------------------------------

/**
 * Every version of every quotation this vendor has on an RFQ (brief 7.8).
 *
 * Ordered newest first within each crane series, so the latest is the row a
 * reader looks at first and the earlier ones are still there underneath it.
 */
export async function listQuotationHistory(rfqId: string, actor: Actor) {
  assertVendor(actor);
  const recipient = await loadRecipient(rfqId, actor);

  const quotations = await prisma.quotation.findMany({
    where: { rfqId, vendorId: requireVendorId(actor) },
    select: {
      id: true,
      craneId: true,
      version: true,
      isLatest: true,
      rentalRate: true,
      rateBasis: true,
      mobilisationCharges: true,
      demobilisationCharges: true,
      taxBasis: true,
      totalQuotedValue: true,
      calculationNote: true,
      status: true,
      submittedAt: true,
      warnings: true,
      crane: {
        select: {
          serialRegistrationNo: true,
          craneCode: true,
          typeOfCrane: { select: { name: true } },
          capacityT: true,
        },
      },
    },
    orderBy: [{ craneId: "asc" }, { version: "desc" }],
  });

  const series = new Map<string, typeof quotations>();
  for (const q of quotations) {
    const list = series.get(q.craneId) ?? [];
    list.push(q);
    series.set(q.craneId, list);
  }

  return {
    rfqId: recipient.rfq.id,
    rfqNumber: recipient.rfq.rfqNumber,
    series: [...series.entries()].map(([craneId, list]) => ({
      craneId,
      craneLabel: `${list[0].crane.craneCode} · ${list[0].crane.typeOfCrane.name} ${formatCapacityT(list[0].crane.capacityT)} — ${list[0].crane.serialRegistrationNo}`,
      versions: list.map((q) => ({
        quotationId: q.id,
        version: q.version,
        isLatest: q.isLatest,
        rentalRate: Number(q.rentalRate),
        rateBasis: q.rateBasis,
        mobilisationCharges: Number(q.mobilisationCharges),
        demobilisationCharges: Number(q.demobilisationCharges),
        taxBasis: q.taxBasis,
        totalQuotedValue: Number(q.totalQuotedValue),
        calculationNote: q.calculationNote,
        status: q.status,
        submittedAt: q.submittedAt.toISOString(),
        warnings: (q.warnings ?? []) as Array<{
          code: string;
          message: string;
        }>,
      })),
    })),
  };
}

// ---------------------------------------------------------------------------
// Ownership helper
// ---------------------------------------------------------------------------

/**
 * Loads a quotation the caller owns.
 *
 * Vendor id in the where clause, so another vendor's quotation id is a 404
 * rather than a 403 that would confirm it exists. This is the rule brief 6.6
 * exists to enforce and the one M5's done-when calls out explicitly.
 */
async function loadOwnQuotation(quotationId: string, actor: Actor) {
  const vendorId = requireVendorId(actor);
  const quotation = await prisma.quotation.findFirst({
    where: { id: quotationId, vendorId },
    select: {
      id: true,
      rfqId: true,
      vendorId: true,
      craneId: true,
      threadId: true,
      version: true,
      isLatest: true,
      status: true,
      totalQuotedValue: true,
    },
  });
  if (!quotation) throw AppError.notFound("That quotation was not found");
  return quotation;
}

/** Exported for the internal tracking screen: a quotation's own attachments. */
export async function listQuotationAttachments(
  quotationId: string,
  actor: Actor,
) {
  assertVendor(actor);
  await loadOwnQuotation(quotationId, actor);
  const attachments = await prisma.quotationAttachment.findMany({
    where: { quotationId },
    select: {
      id: true,
      kind: true,
      fileName: true,
      mimeType: true,
      sizeBytes: true,
    },
    orderBy: { id: "asc" },
  });
  return { attachments };
}

/** Exported for the internal tracking screen: a quotation's own attachments. */
