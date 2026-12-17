import { createHash } from "node:crypto";
import { emailAmount } from "../lib/emailFormat";
import { env } from "../config/env";
import { prisma } from "../lib/database";
import { Prisma } from "../generated/prisma/client";
import {
  CraneStatus,
  OfferParty,
  QuotationStatus,
  QuoteSource,
  RfqStatus,
  ThreadClosedReason,
  ThreadStatus,
} from "../generated/prisma/client";
import type { AuthedRequest } from "../middleware/auth";
import { AppError } from "../middleware/errorHandler";
import { can } from "../utils/rbac";
import {
  calculateTotal,
  reviseQuotationSchema,
  submitQuotationSchema,
  withdrawQuotationSchema,
  type DayBasisContext,
} from "../validation/quotationFields";
import {
  acceptOfferSchema,
  closeThreadSchema,
  offerSchema,
  previewOfferSchema,
  rejectOfferSchema,
  startThreadSchema,
  type SubmitOfferInput,
} from "../validation/threadFields";
import { Raw, sendTemplate, type TemplateVars } from "./email.service";
import { replyAddressFor } from "./replyAddress.service";
import { recordAudit } from "./audit.service";
import { onQuotesReceived } from "./enquiryTrail.service";
import { awardBlocker } from "./awardCheck.service";
import { taggedCraneIdsOf } from "./rfq-snapshot";
import { findOverlappingReservation, reservationWindowForRfq } from "./reservations.service";
import {
  assertAvailability,
  assertCraneQuotable,
  computeWarnings,
  quoteBlockers,
  craneSnapshot,
  dayBasisFor,
  distanceToSite,
  loadCraneForQuote,
  notifyCreatorOfQuotation,
  type Actor,
  type RecipientRow,
} from "./quotation.service";

/**
 * Quote threads replace negotiation rounds and deadlines.
 *
 * One thread exists for every (RFQ, vendor, crane) the RFQ was sent with. Each
 * offer on it is an ordinary `Quotation` row, so the award, comparison and
 * reservation code keep reading the same table. There is no round object and no
 * respond-by time: the thread's status names whose turn it is.
 *
 * Every write takes `expectedVersion` and increments the thread version inside
 * a transaction. A stale token gets exactly the message the UI shows:
 * "This quote just changed, please refresh."
 */

const STALE_MESSAGE = "This quote just changed, please refresh.";
const TERMINAL: ThreadStatus[] = [ThreadStatus.AWARDED, ThreadStatus.CLOSED];

const THREAD_SELECT = {
  id: true,
  rfqId: true,
  vendorId: true,
  craneId: true,
  status: true,
  closedReason: true,
  closedAt: true,
  version: true,
  createdAt: true,
  updatedAt: true,
  vendor: { select: { id: true, name: true } },
  crane: {
    select: {
      id: true,
      typeOfCraneCode: true,
      serialRegistrationNo: true,
      craneCode: true,
      capacityT: true,
      currentLocation: true,
      loadChartFileRef: true,
      loadChartFileName: true,
    },
  },
  rfq: {
    include: {
      siteState: { select: { name: true } },
      craneTypeRef: { select: { name: true } },
    },
  },
  quotations: { orderBy: [{ version: "desc" }, { id: "desc" }] },
} satisfies Prisma.QuoteThreadSelect;

type ThreadRow = Prisma.QuoteThreadGetPayload<{ select: typeof THREAD_SELECT }>;
type OfferRow = ThreadRow["quotations"][number];

export interface ActorInput {
  id: string;
  email: string;
  role: AuthedRequest["user"]["role"];
  vendorId: string | null;
}

function asActor(input: ActorInput): Actor {
  return input as Actor;
}

function fail(message: string, code: string, status = 409): never {
  throw new AppError(message, status, code);
}

function stale(): never {
  fail(STALE_MESSAGE, "VERSION_CONFLICT");
}

function isSml(actor: ActorInput): boolean {
  return actor.role === "admin_user" || actor.role === "sales_user";
}

function assertSml(actor: ActorInput): void {
  if (!isSml(actor)) fail("Only SML staff can take this action", "FORBIDDEN", 403);
  if (!can(actor.role, "quotation:counter")) {
    fail("You do not have permission to counter a quotation", "FORBIDDEN", 403);
  }
}

function assertVendor(actor: ActorInput): string {
  if (actor.role !== "vendor_user") fail("Only a vendor can take this action", "FORBIDDEN", 403);
  if (!actor.vendorId) fail("Your account is not linked to a vendor", "FORBIDDEN", 403);
  return actor.vendorId;
}

function threadIdFor(rfqId: string, vendorId: string, craneId: string): string {
  return createHash("md5")
    .update(`quote-thread:${rfqId}:${vendorId}:${craneId}`)
    .digest("hex");
}

function decimal(value: Prisma.Decimal | null | undefined): number | null {
  return value === null || value === undefined ? null : Number(value);
}

function warningsOf(value: Prisma.JsonValue): Array<{ code: string; message: string }> {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (typeof item !== "object" || item === null) return [];
    const row = item as Record<string, unknown>;
    if (typeof row.code !== "string" || typeof row.message !== "string") return [];
    return [{ code: row.code, message: row.message }];
  });
}

function offerView(offer: OfferRow, thread: ThreadRow) {
  const latest = thread.quotations[0];
  return {
    id: offer.id,
    threadId: offer.threadId,
    version: offer.version,
    offeredBy: offer.offeredBy,
    source: offer.source,
    onBehalfOfVendor: offer.onBehalfOfVendor,
    message: offer.message,
    totalQuotedValue: Number(offer.totalQuotedValue),
    rentalRate: Number(offer.rentalRate),
    rateBasis: offer.rateBasis,
    mobilisationCharges: Number(offer.mobilisationCharges),
    demobilisationCharges: Number(offer.demobilisationCharges),
    taxBasis: offer.taxBasis,
    availabilityConfirmed: offer.availabilityConfirmed,
    availableFrom: offer.availableFrom?.toISOString() ?? null,
    deviationText: offer.deviationText,
    remarks: offer.remarks,
    warnings: warningsOf(offer.warnings),
    calculationNote: offer.calculationNote,
    submittedAt: offer.submittedAt.toISOString(),
    isLatest: offer.id === latest?.id,
    craneLocationSnapshot: offer.craneLocationSnapshot,
    distanceToSiteKm: decimal(offer.distanceToSiteKm),
    distanceMethod: offer.distanceMethod,
  };
}

function allowedActions(thread: ThreadRow, actor: ActorInput): string[] {
  if (TERMINAL.includes(thread.status)) return [];
  const current = thread.quotations[0] ?? null;
  if (actor.role === "vendor_user") {
    if (actor.vendorId !== thread.vendorId) return [];
    if (thread.status === ThreadStatus.WAITING_FOR_VENDOR) {
      // Nothing quoted yet: the vendor can quote, or say it cannot quote this crane.
      if (!current) return ["send_quote", "decline"];
      return current.offeredBy === OfferParty.SML
        ? ["accept", "counter", "decline"]
        : ["counter", "decline"];
    }
    // An accepted counter is binding on the vendor's side. It stays read-only
    // while SML decides whether to make the award.
    if (thread.status === ThreadStatus.VENDOR_ACCEPTED) return [];
    // Vendor offer is with SML: the vendor may improve it or step away.
    return ["update_offer", "withdraw"];
  }
  if (!isSml(actor) || !can(actor.role, "quotation:award")) return [];
  if (thread.status === ThreadStatus.VENDOR_ACCEPTED) {
    return ["accept", "reject", "close", "log_vendor_offer"];
  }
  if (thread.status === ThreadStatus.WAITING_FOR_SML) {
    return ["accept", "counter", "reject", "log_vendor_offer"];
  }
  // Waiting for the vendor. "Edit counter" only when the latest offer is SML's
  // own counter: with no quote yet, or the vendor's offer on top, there is no
  // counter to edit (the same rule `assertOfferAction` enforces on save).
  return current?.offeredBy === OfferParty.SML
    ? ["close", "edit_counter", "log_vendor_offer"]
    : ["close", "log_vendor_offer"];
}

function threadSummary(thread: ThreadRow, actor: ActorInput) {
  const latest = thread.quotations[0] ?? null;
  return {
    id: thread.id,
    rfqId: thread.rfqId,
    vendorId: thread.vendorId,
    vendorName: thread.vendor.name,
    craneId: thread.craneId,
    craneLabel: `${thread.crane.typeOfCraneCode} · ${Number(thread.crane.capacityT)} t · ${thread.crane.currentLocation}`,
    serialRegistrationNo: thread.crane.serialRegistrationNo,
    craneCode: thread.crane.craneCode,
    status: thread.status,
    /** The concurrency token. It can move without a new offer (acceptance). */
    version: thread.version,
    closedReason: thread.closedReason,
    currentOffer: latest ? offerView(latest, thread) : null,
    quoted: thread.quotations.some((offer) => offer.offeredBy === OfferParty.VENDOR),
    lastActivityAt: (latest?.submittedAt ?? thread.updatedAt).toISOString(),
    distanceToSiteKm: decimal(latest?.distanceToSiteKm),
    allowedActions: allowedActions(thread, actor),
    /** A vendor quote needs the crane's load chart; the quote form asks for one when this is false. */
    craneHasLoadChart: Boolean(thread.crane.loadChartFileRef || thread.crane.loadChartFileName),
    /** Why SML's Accept & award would be refused right now; set by `withAwardBlocker`. */
    awardBlocker: null as string | null,
  };
}

/**
 * SML's Accept & award runs the award, so it is checked against the same rules
 * up front and the page can disable the button with the reason. A vendor's
 * Accept does not award anything, so it is left alone.
 */
async function withAwardBlocker<T extends ReturnType<typeof threadSummary>>(
  summary: T,
  thread: ThreadRow,
  actor: ActorInput,
): Promise<T> {
  const latest = thread.quotations[0];
  if (!isSml(actor) || !latest || !summary.allowedActions.includes("accept")) return summary;
  return { ...summary, awardBlocker: (await awardBlocker(latest.id))?.message ?? null };
}

async function assertReadable(thread: ThreadRow, actor: ActorInput): Promise<void> {
  if (isSml(actor)) return;
  const vendorId = assertVendor(actor);
  if (vendorId !== thread.vendorId) {
    fail("That crane quote was not sent to you", "NOT_FOUND", 404);
  }
  const recipient = await prisma.rfqVendorRecipient.findFirst({
    where: { rfqId: thread.rfqId, vendorId },
    select: { id: true },
  });
  if (!recipient) fail("That RFQ was not sent to you", "NOT_FOUND", 404);
}

async function loadThread(id: string, actor: ActorInput): Promise<ThreadRow> {
  const thread = await prisma.quoteThread.findUnique({
    where: { id },
    select: THREAD_SELECT,
  });
  if (!thread) fail("That crane quote was not found", "NOT_FOUND", 404);
  await assertReadable(thread, actor);
  return thread;
}

function assertRfqOpen(status: RfqStatus): void {
  if (status === RfqStatus.CANCELLED) {
    fail("SML cancelled this RFQ, so it can no longer be quoted.", "RFQ_CANCELLED");
  }
  if (status === RfqStatus.AWARDED) {
    fail("SML has awarded this RFQ, so quotations can no longer be submitted or changed.", "RFQ_AWARDED");
  }
}

function assertLive(thread: ThreadRow): void {
  // The RFQ's own state is the reason a vendor needs to hear, ahead of the crane
  // quote having been closed by it.
  assertRfqOpen(thread.rfq.status);
  if (TERMINAL.includes(thread.status)) {
    fail(
      `This crane quote is ${thread.status.toLowerCase().replace(/_/g, " ")}.`,
      "THREAD_CLOSED",
    );
  }
}

function assertVersion(thread: ThreadRow, expectedVersion: number): void {
  if (thread.version !== expectedVersion) stale();
}

type OfferAction =
  | "send_quote"
  | "update_offer"
  | "counter"
  | "edit_counter"
  | "log_vendor_offer";

function assertOfferAction(thread: ThreadRow, actor: ActorInput, action: OfferAction): void {
  assertLive(thread);
  const current = thread.quotations[0] ?? null;
  if (isSml(actor)) {
    assertSml(actor);
    if (action === "log_vendor_offer") return;
    if (
      (action === "counter" && thread.status === ThreadStatus.WAITING_FOR_SML) ||
      (action === "edit_counter" &&
        thread.status === ThreadStatus.WAITING_FOR_VENDOR &&
        current?.offeredBy === OfferParty.SML)
    ) {
      return;
    }
    fail("This action is not available on this crane quote.", "NOT_YOUR_TURN");
  }
  const vendorId = assertVendor(actor);
  if (vendorId !== thread.vendorId) fail("That crane quote was not sent to you", "NOT_FOUND", 404);
  if (action === "send_quote") {
    if (thread.status === ThreadStatus.WAITING_FOR_VENDOR && !current) return;
    fail("This crane quote already has an open offer.", "NOT_YOUR_TURN");
  }
  if (action === "update_offer" && thread.status === ThreadStatus.WAITING_FOR_SML && current?.offeredBy === OfferParty.VENDOR) {
    return;
  }
  if (action === "counter" && thread.status === ThreadStatus.WAITING_FOR_VENDOR && current?.offeredBy === OfferParty.SML) {
    return;
  }
  fail("This action is not available on this crane quote.", "NOT_YOUR_TURN");
}

function offerWarnings(input: {
  total: number;
  previousTotal: number | null;
  taxBasis: string;
  previousTaxBasis: string | null;
  offeredBy: OfferParty;
}): { warnings: Array<{ code: string; message: string }>; notes: Array<{ code: string; message: string }> } {
  const warnings: Array<{ code: string; message: string }> = [];
  const notes: Array<{ code: string; message: string }> = [];
  if (input.previousTotal !== null && input.total > input.previousTotal) {
    warnings.push(
      input.offeredBy === OfferParty.SML
        ? {
            code: "COUNTER_ABOVE_VENDOR_PRICE",
            message: `This counter is above the standing offer of ₹${input.previousTotal.toLocaleString("en-IN", { maximumFractionDigits: 2 })}.`,
          }
        : {
            code: "VENDOR_RAISED_PRICE",
            message: `This offer is above your previous price of ₹${input.previousTotal.toLocaleString("en-IN", { maximumFractionDigits: 2 })}.`,
          },
    );
  }
  if (input.previousTaxBasis !== null && input.taxBasis !== input.previousTaxBasis) {
    notes.push({
      code: "TAX_BASIS_DIFFERS",
      message: "The tax basis differs from the offer being answered. Compare like for like before accepting.",
    });
  }
  return { warnings, notes };
}

function threadUrl(thread: ThreadRow): string {
  const base = env.appUrl;
  return `${base}/app/rfqs/${thread.rfqId}?thread=${thread.id}`;
}

async function emailsForVendor(vendorId: string, rfqId: string): Promise<string[]> {
  const recipients = await prisma.rfqVendorRecipient.findMany({
    where: { rfqId, vendorId },
    select: { emails: true },
  });
  return recipients.flatMap((recipient) => recipient.emails);
}

async function notify(
  thread: ThreadRow,
  addresses: string[],
  template: "thread_counter_to_vendor" | "thread_rejected" | "thread_awarded" | "thread_closed",
  vars: TemplateVars,
): Promise<void> {
  const base = {
    rfqNumber: thread.rfq.rfqNumber,
    vendorName: thread.vendor.name ?? "The vendor",
    craneLabel: `${thread.crane.typeOfCraneCode} · ${Number(thread.crane.capacityT)} t`,
    threadUrl: threadUrl(thread),
    ...vars,
  };
  for (const address of addresses) {
    // Only a counter invites an answer; a revised price emailed back is captured
    // like any quote. Award/close mail keeps the default sender reply address.
    const replyTo =
      template === "thread_counter_to_vendor" ? replyAddressFor(thread.rfqId, thread.vendorId) : undefined;
    await sendTemplate({ to: address, template, entity: "quote_thread", entityId: thread.id, vars: base, replyTo })
      .then(() => undefined)
      .catch((error: unknown) => console.error(`[thread] ${template} email failed`, error));
  }
}

/** Creates the thread rows a dispatch implies. Safe to call repeatedly. */
export async function ensureThreadsForRfq(rfqId: string): Promise<void> {
  const recipients = await prisma.rfqVendorRecipient.findMany({
    where: { rfqId },
    select: { vendorId: true, candidateSnapshot: true },
  });
  const rows: Prisma.QuoteThreadUncheckedCreateInput[] = [];
  for (const recipient of recipients) {
    for (const craneId of taggedCraneIdsOf(recipient.candidateSnapshot)) {
      rows.push({
        id: threadIdFor(rfqId, recipient.vendorId, craneId),
        rfqId,
        vendorId: recipient.vendorId,
        craneId,
        status: ThreadStatus.WAITING_FOR_VENDOR,
        version: 0,
      });
    }
  }
  if (rows.length === 0) return;
  await prisma.quoteThread.createMany({ data: rows, skipDuplicates: true });
}

/** Creates one thread for a vendor quoting a crane outside its snapshot. */
export async function ensureThreadForCrane(
  rfqId: string,
  vendorId: string,
  craneId: string,
): Promise<void> {
  await prisma.quoteThread.upsert({
    where: {
      rfqId_vendorId_craneId: { rfqId, vendorId, craneId },
    },
    create: {
      id: threadIdFor(rfqId, vendorId, craneId),
      rfqId,
      vendorId,
      craneId,
      status: ThreadStatus.WAITING_FOR_VENDOR,
      version: 0,
    },
    update: {},
  });
}

/**
 * Active cranes a vendor may answer this RFQ with: its own fleet only (decided
 * 2026-12-15). Other vendors' cranes are never listed, so no vendor sees a
 * competitor's machines, serials or locations. The frontend removes cranes that
 * already have a thread on this RFQ.
 */
export async function quoteCandidates(rfqId: string, actor: ActorInput) {
  const vendorId = assertVendor(actor);
  const recipient = await prisma.rfqVendorRecipient.findFirst({
    where: { rfqId, vendorId },
    select: {
      rfq: {
        select: {
          status: true,
          craneType: true,
          craneTypeRef: { select: { name: true } },
          requiredStartDate: true,
          startDateTbc: true,
        },
      },
    },
  });
  if (!recipient) fail("That RFQ was not sent to you", "NOT_FOUND", 404);
  if (recipient.rfq.status === RfqStatus.CANCELLED) {
    fail("SML cancelled this RFQ, so it can no longer be quoted.", "RFQ_CANCELLED");
  }
  if (recipient.rfq.status === RfqStatus.AWARDED) {
    fail("This RFQ has already been awarded.", "RFQ_AWARDED");
  }

  // Every active crane of the vendor's own fleet is listed, whatever its status
  // (decided 2026-12-14); each carries why it cannot be quoted yet.
  const rows = await prisma.crane.findMany({
    where: {
      isActive: true,
      vendorId,
    },
    orderBy: [
      { vendorId: "asc" },
      { typeOfCraneCode: "asc" },
      { capacityT: "asc" },
    ],
    select: {
      id: true,
      vendorId: true,
      serialRegistrationNo: true,
      craneCode: true,
      typeOfCraneCode: true,
      capacityT: true,
      currentLocation: true,
      make: true,
      model: true,
      currentStatus: true,
      availableFrom: true,
      typeOfCrane: { select: { name: true } },
      vendor: { select: { name: true } },
    },
  });

  return {
    cranes: rows.map((crane) => ({
      currentStatus: crane.currentStatus,
      availableFrom: crane.availableFrom?.toISOString() ?? null,
      blockers: quoteBlockers(recipient.rfq, crane),
      id: crane.id,
      vendorId: crane.vendorId,
      vendorName: crane.vendor.name,
      isOwn: crane.vendorId === vendorId,
      serialRegistrationNo: crane.serialRegistrationNo,
      craneCode: crane.craneCode,
      typeOfCraneCode: crane.typeOfCraneCode,
      typeOfCraneName: crane.typeOfCrane.name,
      capacityT: Number(crane.capacityT),
      currentLocation: crane.currentLocation,
      make: crane.make,
      model: crane.model,
    })),
  };
}

/**
 * Starts a fresh crane quote for a vendor on any active crane record.
 *
 * Tagged cranes are a pointer, not a limit. The thread is created empty so the
 * ordinary offer form can price it; the same availability checks the offer path
 * runs are enforced here first, so a rejected crane never leaves a stray row in
 * the table.
 */
export async function startVendorThread(
  rfqId: string,
  actor: ActorInput,
  raw: unknown,
): Promise<{ thread: ReturnType<typeof threadSummary> }> {
  const input = startThreadSchema.parse(raw ?? {});
  const vendorId = assertVendor(actor);
  const recipient = await prisma.rfqVendorRecipient.findFirst({
    where: { rfqId, vendorId },
    select: { rfq: { select: { id: true, status: true } } },
  });
  if (!recipient) fail("That RFQ was not sent to you", "NOT_FOUND", 404);
  if (recipient.rfq.status === RfqStatus.CANCELLED) {
    fail("SML cancelled this RFQ, so it can no longer be quoted.", "RFQ_CANCELLED");
  }
  if (recipient.rfq.status === RfqStatus.AWARDED) {
    fail("This RFQ has already been awarded.", "RFQ_AWARDED");
  }

  // Only the vendor's own crane can be quoted (decided 2026-12-15).
  const crane = await prisma.crane.findFirst({
    where: { id: input.craneId, vendorId },
    select: { id: true, isActive: true, currentStatus: true },
  });
  if (!crane) fail("That crane is not in your fleet", "NOT_FOUND", 404);
  if (!crane.isActive) fail("That crane is deactivated", "CRANE_INACTIVE", 400);
  // Status and type are checked when the quote itself is sent (quoteBlockers),
  // where the vendor can update the crane's status first.

  await ensureThreadForCrane(rfqId, vendorId, input.craneId);
  const thread = await prisma.quoteThread.findUnique({
    where: { rfqId_vendorId_craneId: { rfqId, vendorId, craneId: input.craneId } },
    select: THREAD_SELECT,
  });
  if (!thread) fail("That crane quote was not found", "NOT_FOUND", 404);
  return { thread: threadSummary(thread, actor) };
}

export async function listThreads(rfqId: string, actor: ActorInput): Promise<{
  threads: ReturnType<typeof threadSummary>[];
  quotedCount: number;
  threadCount: number;
  needsMyActionCount: number;
}> {
  await ensureThreadsForRfq(rfqId);
  const threads = await prisma.quoteThread.findMany({
    where: {
      rfqId,
      ...(isSml(actor) ? {} : { vendorId: assertVendor(actor) }),
    },
    select: THREAD_SELECT,
    orderBy: [{ crane: { typeOfCraneCode: "asc" } }, { createdAt: "asc" }],
  });
  const summaries = await Promise.all(
    threads.map((thread) => withAwardBlocker(threadSummary(thread, actor), thread, actor)),
  );
  return {
    threads: summaries,
    quotedCount: summaries.filter((thread) => thread.quoted).length,
    threadCount: summaries.length,
    needsMyActionCount: summaries.filter((thread) => thread.allowedActions.length > 0).length,
  };
}

export async function getThread(id: string, actor: ActorInput): Promise<{
  thread: ReturnType<typeof threadSummary> & {
    offers: ReturnType<typeof offerView>[];
    rfq: {
      rfqNumber: string;
      status: RfqStatus;
      craneType: string;
      capacityT: number;
      siteLocation: string;
      requiredStartDate: string;
      durationValue: number;
      durationUnit: string;
      quantity: number;
    };
  };
}> {
  const thread = await loadThread(id, actor);
  return {
    thread: {
      ...(await withAwardBlocker(threadSummary(thread, actor), thread, actor)),
      offers: thread.quotations.map((offer) => offerView(offer, thread)),
      rfq: {
        rfqNumber: thread.rfq.rfqNumber,
        status: thread.rfq.status,
        craneType: thread.rfq.craneType,
        capacityT: Number(thread.rfq.capacityT),
        siteLocation: thread.rfq.siteLocation,
        requiredStartDate: thread.rfq.requiredStartDate.toISOString(),
        durationValue: Number(thread.rfq.durationValue),
        durationUnit: thread.rfq.durationUnit,
        quantity: thread.rfq.quantity,
      },
    },
  };
}

/**
 * Whether this thread's crane can be quoted right now, by type and status
 * (decided 2026-12-14): the same check a vendor's offer meets on send. Lets the
 * quote screen say why before the vendor fills the form, and whether they can
 * fix it themselves (their own crane, a status/date problem).
 */
export async function craneQuoteCheck(threadId: string, actor: ActorInput) {
  const thread = await loadThread(threadId, actor);
  const crane = await loadCraneForQuote(thread.craneId);
  const blockers = quoteBlockers(thread.rfq as RecipientRow["rfq"], crane);
  const ownCrane =
    actor.role === "vendor_user" &&
    Boolean(actor.vendorId) &&
    (await prisma.crane.count({ where: { id: crane.id, vendorId: actor.vendorId ?? "" } })) > 0;
  return {
    craneId: crane.id,
    currentStatus: crane.currentStatus,
    availableFrom: crane.availableFrom?.toISOString() ?? null,
    blockers,
    canFixStatus: ownCrane && blockers.some((b) => b.code !== "CRANE_TYPE_DIFFERS"),
  };
}

export async function previewOffer(threadId: string, actor: ActorInput, raw: unknown) {
  const thread = await loadThread(threadId, actor);
  const input = previewOfferSchema.parse(raw ?? {});
  const crane = await loadCraneForQuote(thread.craneId);
  const dayBasis: DayBasisContext = await dayBasisFor(thread.rfq as RecipientRow["rfq"]);
  const total = calculateTotal({
    rentalRate: input.rentalRate,
    rateBasis: input.rateBasis,
    durationValue: Number(thread.rfq.durationValue),
    durationUnit: thread.rfq.durationUnit,
    mobilisationCharges: input.mobilisationCharges,
    demobilisationCharges: input.demobilisationCharges,
    dayBasis,
  });
  const previous = thread.quotations[0];
  const priceWarnings = offerWarnings({
    total: total.total,
    previousTotal: previous ? Number(previous.totalQuotedValue) : null,
    taxBasis: input.taxBasis,
    previousTaxBasis: previous?.taxBasis ?? null,
    offeredBy: isSml(actor) ? OfferParty.SML : OfferParty.VENDOR,
  });
  return {
    result: {
      totalQuotedValue: total.total,
      calculationNote: total.note,
      warnings: [...computeWarnings(thread.rfq as RecipientRow["rfq"], crane), ...priceWarnings.warnings],
      notes: priceWarnings.notes,
    },
  };
}

/** Refuses with the RFQ's own reason (awarded, cancelled) when it is no longer taking quotes. */
export async function assertThreadRfqOpen(threadId: string, actor: ActorInput): Promise<void> {
  const thread = await loadThread(threadId, actor);
  assertRfqOpen(thread.rfq.status);
}

export async function appendOffer(
  threadId: string,
  actor: ActorInput,
  action: OfferAction,
  raw: unknown,
): Promise<{ result: { threadId: string; offerId: string; version: number; status: ThreadStatus } }> {
  const input: SubmitOfferInput = offerSchema.parse(raw ?? {});
  const thread = await loadThread(threadId, actor);
  // Before the version check: an award bumps the version, and the vendor should
  // hear that the RFQ is awarded, not that the quote "just changed".
  assertRfqOpen(thread.rfq.status);
  assertVersion(thread, input.expectedVersion);
  assertOfferAction(thread, actor, action);

  const offeredBy =
    action === "log_vendor_offer" || !isSml(actor) ? OfferParty.VENDOR : OfferParty.SML;
  const crane = await loadCraneForQuote(thread.craneId);
  // A quote carries the crane's load chart. The vendor attaches one while quoting
  // (the form uploads it to the crane first); SML counters need none.
  if (offeredBy === OfferParty.VENDOR && !crane.loadChartFileRef && !crane.loadChartFileName) {
    fail(
      "Upload a load chart for this crane before quoting",
      "LOAD_CHART_REQUIRED",
      400,
    );
  }
  // A vendor's own offer must meet the type and status rules; an SML counter or
  // an offer SML logs for the vendor carries them as warnings instead.
  await assertCraneQuotable(crane, thread.rfq as RecipientRow["rfq"], {
    enforceStatusRules: offeredBy === OfferParty.VENDOR && !isSml(actor),
  });
  // The vendor says the crane is free for the whole requirement (unless the start is TBC).
  if (offeredBy === OfferParty.VENDOR) assertAvailability(thread.rfq as RecipientRow["rfq"], input);

  const dayBasis: DayBasisContext = await dayBasisFor(thread.rfq as RecipientRow["rfq"]);
  const total = calculateTotal({
    rentalRate: input.rentalRate,
    rateBasis: input.rateBasis,
    durationValue: Number(thread.rfq.durationValue),
    durationUnit: thread.rfq.durationUnit,
    mobilisationCharges: input.mobilisationCharges,
    demobilisationCharges: input.demobilisationCharges,
    dayBasis,
  });
  const previous = thread.quotations[0];
  const priceWarnings = offerWarnings({
    total: total.total,
    previousTotal: previous ? Number(previous.totalQuotedValue) : null,
    taxBasis: input.taxBasis,
    previousTaxBasis: previous?.taxBasis ?? null,
    offeredBy,
  });
  const warnings = [
    ...computeWarnings(thread.rfq as RecipientRow["rfq"], crane),
    ...priceWarnings.warnings,
  ];
  // Advisories are stored on the offer and shown to both sides; they never
  // block sending (decided 2026-12-15).

  const distance = await distanceToSite(thread.rfq as RecipientRow["rfq"], crane);
  const version = thread.version + 1;
  const nextStatus =
    offeredBy === OfferParty.VENDOR ? ThreadStatus.WAITING_FOR_SML : ThreadStatus.WAITING_FOR_VENDOR;
  const source =
    action === "log_vendor_offer"
      // Typed in by SML, so never "portal"; email and WhatsApp stay as given.
      ? input.source === QuoteSource.PORTAL
        ? QuoteSource.MANUAL
        : input.source
      : isSml(actor)
        ? QuoteSource.MANUAL
        : QuoteSource.PORTAL;
  // Only an offer SML logs for the vendor is "on behalf". A counter is SML's own.
  const onBehalfOfVendor = action === "log_vendor_offer";

  let offerId = "";
  await prisma.$transaction(async (tx) => {
    const updated = await tx.quoteThread.updateMany({
      where: { id: thread.id, version: input.expectedVersion },
      data: { status: nextStatus, version },
    });
    if (updated.count !== 1) stale();

    await tx.quotation.updateMany({
      where: { threadId: thread.id, isLatest: true },
      data: { isLatest: false },
    });

    const offer = await tx.quotation.create({
      data: {
        rfqId: thread.rfqId,
        vendorId: thread.vendorId,
        craneId: thread.craneId,
        threadId: thread.id,
        version,
        isLatest: true,
        offeredBy,
        source,
        onBehalfOfVendor,
        message: input.message,
        rentalRate: input.rentalRate,
        rateBasis: input.rateBasis,
        mobilisationCharges: input.mobilisationCharges,
        demobilisationCharges: input.demobilisationCharges,
        taxBasis: input.taxBasis,
        totalQuotedValue: total.total,
        calculationNote: total.note,
        availableFrom: input.availableFrom,
        // Only the vendor can confirm its crane is free. An SML counter carries
        // the vendor's latest answer instead of one SML typed.
        availabilityConfirmed:
          offeredBy === OfferParty.SML
            ? (await prisma.quotation.findFirst({
                where: { threadId: thread.id, offeredBy: OfferParty.VENDOR },
                orderBy: { version: "desc" },
                select: { availabilityConfirmed: true },
              }))?.availabilityConfirmed ?? false
            : input.availabilityConfirmed,
        acceptsCommercialTerms: true,
        deviationText: input.deviationText,
        remarks: input.message,
        warnings: warnings as unknown as Prisma.InputJsonValue,
        craneLocationSnapshot: craneSnapshot(crane) as unknown as Prisma.InputJsonValue,
        distanceToSiteKm: distance?.km ?? null,
        distanceMethod: distance?.method ?? null,
        status: QuotationStatus.SUBMITTED,
      },
      select: { id: true },
    });
    offerId = offer.id;
  });

  await recordAudit({
    entity: "quote_thread",
    entityId: thread.id,
    action,
    oldValue: { version: thread.version, status: thread.status },
    newValue: { version, status: nextStatus, offerId, offeredBy },
    craneId: thread.craneId,
    actor: asActor(actor),
    onBehalfOfVendor: onBehalfOfVendor || offeredBy === OfferParty.VENDOR,
  });

  // A vendor's offer (portal quote, revision, or one logged for them) is a quote on
  // the line. The trail never moves backwards, so a later offer after evaluation or
  // an award leaves the line where it is.
  if (offeredBy === OfferParty.VENDOR && thread.rfq.enquiryLineId) {
    await onQuotesReceived(thread.rfq.enquiryLineId, null);
  }

  // The RFQ's creator hears about a quote the vendor sent itself. An offer SML
  // logged was typed in by SML, so it needs no email.
  if (offeredBy === OfferParty.VENDOR && action !== "log_vendor_offer") {
    await notifyCreatorOfQuotation(
      thread.rfq as RecipientRow["rfq"],
      { vendorId: thread.vendorId },
      version,
      crane,
      total.total,
      distance,
      warnings,
    );
  }

  if (offeredBy === OfferParty.SML) {
    await notify(thread, await emailsForVendor(thread.vendorId, thread.rfqId), "thread_counter_to_vendor", {
      totalQuotedValue: emailAmount(total.total),
      messageBlock: input.message ? new Raw(input.message) : "",
    });
  }

  return { result: { threadId: thread.id, offerId, version, status: nextStatus } };
}

/**
 * Validates an SML acceptance and returns the quotation the shared award path
 * must award. Vendors use `acceptCounter` instead; theirs is not an award.
 */
export async function prepareAccept(
  threadId: string,
  actor: ActorInput,
  raw: unknown,
): Promise<{ rfqId: string; quotationId: string; expectedVersion: number }> {
  const input = acceptOfferSchema.parse(raw ?? {});
  const thread = await loadThread(threadId, actor);
  assertRfqOpen(thread.rfq.status);
  assertVersion(thread, input.expectedVersion);
  assertLive(thread);
  assertSml(actor);
  if (!allowedActions(thread, actor).includes("accept")) {
    fail("This offer cannot be accepted right now.", "NOT_ALLOWED");
  }
  const latest = thread.quotations[0];
  if (!latest) fail("There is no offer to accept.", "NOT_ALLOWED");
  return { rfqId: thread.rfqId, quotationId: latest.id, expectedVersion: input.expectedVersion };
}

/**
 * A vendor accepting SML's counter records the decision and hands the thread
 * back to SML. It never books a crane: only `prepareAccept` + `awardQuotation`
 * may do that, and those are SML-only.
 */
function day(date: Date): string {
  return date.toLocaleDateString("en-IN", { timeZone: "UTC" });
}

/**
 * Why this crane cannot be offered for this RFQ's dates, or null.
 *
 * Only an award reserves a crane, so accepted counters on other RFQs do not
 * block this one: until SML awards, the vendor may hold several overlapping
 * acceptances. What does block it is a real reservation (an award's booking or
 * the vendor's own block) over the same days, which the award would refuse anyway.
 */
export async function acceptanceClash(thread: {
  id: string;
  craneId: string;
  rfq: { requiredStartDate: Date; startDateTbc: boolean; durationValue: Prisma.Decimal | number; durationUnit: string };
}): Promise<string | null> {
  const window = reservationWindowForRfq({
    requiredStartDate: thread.rfq.requiredStartDate,
    startDateTbc: thread.rfq.startDateTbc,
    durationValue: Number(thread.rfq.durationValue),
    durationUnit: thread.rfq.durationUnit as Parameters<typeof reservationWindowForRfq>[0]["durationUnit"],
  });
  // A TBC start has no dates to clash on; SML checks again at award.
  if (!window) return null;

  const booking = await findOverlappingReservation(thread.craneId, window.start, window.end);
  if (booking) {
    const what = booking.type === "BLOCKED" ? "blocked" : "booked";
    return `This crane is ${what} from ${day(booking.startDate)} to ${day(booking.endDate)}, which overlaps this RFQ's dates. It cannot be offered here.`;
  }
  return null;
}

export async function acceptCounter(
  threadId: string,
  actor: ActorInput,
  raw: unknown,
): Promise<{
  result: { threadId: string; quotationId: string; status: ThreadStatus; version: number };
}> {
  const input = acceptOfferSchema.parse(raw ?? {});
  const vendorId = assertVendor(actor);
  const thread = await loadThread(threadId, actor);
  assertRfqOpen(thread.rfq.status);
  assertVersion(thread, input.expectedVersion);
  assertLive(thread);
  if (vendorId !== thread.vendorId) fail("That crane quote was not sent to you", "NOT_FOUND", 404);
  if (!allowedActions(thread, actor).includes("accept")) {
    fail("This counter cannot be accepted right now.", "NOT_ALLOWED");
  }

  const latest = thread.quotations[0];
  if (!latest) fail("There is no counter to accept.", "NOT_ALLOWED");
  if (latest.offeredBy !== OfferParty.SML) {
    fail("Only an SML counter can be accepted.", "NOT_ALLOWED");
  }
  const clash = await acceptanceClash(thread);
  if (clash) fail(clash, "CRANE_UNAVAILABLE");

  const version = thread.version + 1;
  await prisma.$transaction(async (tx) => {
    const updated = await tx.quoteThread.updateMany({
      where: { id: thread.id, version: input.expectedVersion },
      data: { status: ThreadStatus.VENDOR_ACCEPTED, version },
    });
    if (updated.count !== 1) stale();
  });

  await recordAudit({
    entity: "quote_thread",
    entityId: thread.id,
    action: "accept_counter",
    oldValue: { status: thread.status, version: thread.version },
    newValue: {
      status: ThreadStatus.VENDOR_ACCEPTED,
      version,
      quotationId: latest.id,
      quotationVersion: latest.version,
      reason: input.reason ?? null,
    },
    craneId: thread.craneId,
    actor: asActor(actor),
  });

  await notifyCounterAccepted(thread, Number(latest.totalQuotedValue), input.reason ?? null);

  return {
    result: {
      threadId: thread.id,
      quotationId: latest.id,
      status: ThreadStatus.VENDOR_ACCEPTED,
      version,
    },
  };
}

/**
 * Tells the SML user who sent the counter that the vendor accepted it, so the
 * award decision does not wait on someone opening the app (decided
 * 2026-12-15). Falls back to the internal notify address when that user is
 * inactive or unknown. A mail failure never undoes the acceptance.
 */
async function notifyCounterAccepted(thread: ThreadRow, total: number, reason: string | null): Promise<void> {
  try {
    const counter = await prisma.auditLog.findFirst({
      where: { entity: "quote_thread", entityId: thread.id, action: "counter" },
      orderBy: { createdAt: "desc" },
      select: { actor: { select: { email: true, fullName: true, isActive: true } } },
    });
    const to = counter?.actor?.isActive ? counter.actor.email : env.mail.internalNotifyEmail;
    await sendTemplate({
      to,
      template: "thread_counter_accepted",
      entity: "quote_thread",
      entityId: thread.id,
      vars: {
        requesterName: counter?.actor?.fullName ?? "",
        rfqNumber: thread.rfq.rfqNumber,
        vendorName: thread.vendor.name ?? "The vendor",
        craneLabel: `${thread.crane.typeOfCraneCode} · ${Number(thread.crane.capacityT)} t`,
        totalText: formatInrText(total),
        reasonText: reason ? `Vendor's note: ${reason}` : "",
        threadUrl: threadUrl(thread),
      },
    });
  } catch (err) {
    console.error("[thread] counter-accepted email failed", err instanceof Error ? err.message : err);
  }
}

/** "₹90,000" for an email, in Indian grouping. */
function formatInrText(value: number): string {
  return `₹${Math.round(value).toLocaleString("en-IN")}`;
}

/** Marks the accepted thread AWARDED. Called after awardQuotation succeeds. */
export async function markThreadAwarded(threadId: string, expectedVersion: number): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const updated = await tx.quoteThread.updateMany({
      where: { id: threadId, version: expectedVersion },
      data: { status: ThreadStatus.AWARDED, version: expectedVersion + 1 },
    });
    if (updated.count !== 1) stale();
  });
}

type CloseAction = "withdraw" | "decline" | "reject" | "close";

const CLOSE_REASON: Record<CloseAction, ThreadClosedReason> = {
  withdraw: ThreadClosedReason.WITHDRAWN_BY_VENDOR,
  decline: ThreadClosedReason.DECLINED_BY_VENDOR,
  reject: ThreadClosedReason.REJECTED_BY_SML,
  // A manual close from SML means this thread lost out elsewhere. Cancellation
  // of the whole RFQ is handled separately by closeOpenThreadsForRfq.
  close: ThreadClosedReason.OTHER_VENDOR_AWARDED,
};

export async function closeThread(
  threadId: string,
  actor: ActorInput,
  action: CloseAction,
  raw: unknown,
): Promise<{
  result: { threadId: string; status: ThreadStatus; closedReason: ThreadClosedReason; version: number };
}> {
  const input = closeThreadSchema.parse(raw ?? {});
  const thread = await loadThread(threadId, actor);
  assertRfqOpen(thread.rfq.status);
  assertVersion(thread, input.expectedVersion);
  assertLive(thread);
  if (!allowedActions(thread, actor).includes(action)) {
    fail(`You cannot ${action} this offer right now.`, "NOT_ALLOWED");
  }

  const version = thread.version + 1;
  const closedReason = CLOSE_REASON[action];
  await prisma.$transaction(async (tx) => {
    const updated = await tx.quoteThread.updateMany({
      where: { id: thread.id, version: input.expectedVersion },
      data: { status: ThreadStatus.CLOSED, closedReason, closedAt: new Date(), version },
    });
    if (updated.count !== 1) stale();
    const latest = thread.quotations[0];
    if (latest) {
      const status =
        action === "withdraw" ? QuotationStatus.WITHDRAWN : QuotationStatus.REJECTED;
      await tx.quotation.update({ where: { id: latest.id }, data: { status } });
    }
  });

  await recordAudit({
    entity: "quote_thread",
    entityId: thread.id,
    action,
    oldValue: { status: thread.status, version: thread.version },
    newValue: { status: ThreadStatus.CLOSED, closedReason, version },
    craneId: thread.craneId,
    actor: asActor(actor),
  });

  const addresses = await emailsForVendor(thread.vendorId, thread.rfqId);
  await notify(thread, addresses, action === "reject" || action === "decline" ? "thread_rejected" : "thread_closed", {
    reasonBlock: input.reason ? new Raw(input.reason) : "",
  });

  return { result: { threadId: thread.id, status: ThreadStatus.CLOSED, closedReason, version } };
}

/** Reject takes a mandatory reason; used by SML on a vendor counter. */
export async function rejectThread(
  threadId: string,
  actor: ActorInput,
  raw: unknown,
): Promise<{
  result: { threadId: string; status: ThreadStatus; closedReason: ThreadClosedReason; version: number };
}> {
  const input = rejectOfferSchema.parse(raw ?? {});
  return closeThread(threadId, actor, "reject", {
    expectedVersion: input.expectedVersion,
    reason: input.reason,
  });
}

/**
 * A quote rejected from the crane page ends its negotiation the same way the
 * thread's own Reject does: the thread closes as rejected by SML and the
 * vendor is told. The quotation itself was already marked by `markQuotation`.
 * A thread that is no longer live is left as it is.
 */
export async function closeThreadForRejectedQuote(
  threadId: string,
  actor: ActorInput,
  reason: string | null,
): Promise<void> {
  const thread = await prisma.quoteThread.findUnique({ where: { id: threadId }, select: THREAD_SELECT });
  if (!thread || TERMINAL.includes(thread.status)) return;

  const version = thread.version + 1;
  const updated = await prisma.quoteThread.updateMany({
    where: { id: thread.id, version: thread.version },
    data: {
      status: ThreadStatus.CLOSED,
      closedReason: ThreadClosedReason.REJECTED_BY_SML,
      closedAt: new Date(),
      version,
    },
  });
  if (updated.count !== 1) stale();

  await recordAudit({
    entity: "quote_thread",
    entityId: thread.id,
    action: "reject",
    oldValue: { status: thread.status, version: thread.version },
    newValue: { status: ThreadStatus.CLOSED, closedReason: ThreadClosedReason.REJECTED_BY_SML, version, reason },
    craneId: thread.craneId,
    actor: asActor(actor),
  });

  await notify(thread, await emailsForVendor(thread.vendorId, thread.rfqId), "thread_rejected", {
    reasonBlock: reason ? new Raw(reason) : "",
  });
}

/** Award bookkeeping: the winning thread is AWARDED; a final award closes the rest. */
export async function closeThreadsForAward(
  rfqId: string,
  awardedThreadId: string,
  closeOthers: boolean,
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    if (closeOthers) {
      await tx.quoteThread.updateMany({
        where: {
          rfqId,
          id: { not: awardedThreadId },
          status: {
            in: [
              ThreadStatus.WAITING_FOR_VENDOR,
              ThreadStatus.WAITING_FOR_SML,
              ThreadStatus.VENDOR_ACCEPTED,
            ],
          },
        },
        data: {
          status: ThreadStatus.CLOSED,
          closedReason: ThreadClosedReason.OTHER_VENDOR_AWARDED,
          closedAt: new Date(),
          version: { increment: 1 },
        },
      });
    }
    await tx.quoteThread.updateMany({
      where: { id: awardedThreadId },
      data: { status: ThreadStatus.AWARDED, closedReason: null, closedAt: null },
    });
  });
}

/**
 * A crane booked for some dates cannot be offered for overlapping dates
 * elsewhere: its other live quotes on RFQs whose hire window overlaps the
 * booking are rejected, with the booking named as the reason in the audit
 * trail and on the quotation. A TBC start has no dates, so it is left alone.
 *
 * `notify` emails the vendor the same "not taken forward" mail a manual reject
 * sends. Returns the threads it closed.
 */
export async function rejectThreadsOverlappingBooking(input: {
  craneId: string;
  bookedRfqId: string;
  bookedRfqNumber: string;
  start: Date;
  end: Date;
  actor: ActorInput | null;
  notify: boolean;
}): Promise<string[]> {
  const threads = await prisma.quoteThread.findMany({
    where: {
      craneId: input.craneId,
      rfqId: { not: input.bookedRfqId },
      status: {
        in: [ThreadStatus.WAITING_FOR_VENDOR, ThreadStatus.WAITING_FOR_SML, ThreadStatus.VENDOR_ACCEPTED],
      },
    },
    select: THREAD_SELECT,
  });

  const reason =
    `Crane ${[threads[0]?.crane.craneCode, threads[0]?.crane.serialRegistrationNo].filter(Boolean).join(" · ")} was booked on ${input.bookedRfqNumber} ` +
    `from ${day(input.start)} to ${day(input.end)}, which overlaps this RFQ's dates.`;

  const closed: string[] = [];
  for (const thread of threads) {
    const window = reservationWindowForRfq({
      requiredStartDate: thread.rfq.requiredStartDate,
      startDateTbc: thread.rfq.startDateTbc,
      durationValue: Number(thread.rfq.durationValue),
      durationUnit: thread.rfq.durationUnit as Parameters<typeof reservationWindowForRfq>[0]["durationUnit"],
    });
    if (!window || window.start > input.end || window.end < input.start) continue;

    const version = thread.version + 1;
    const latest = thread.quotations[0];
    const done = await prisma.$transaction(async (tx) => {
      const updated = await tx.quoteThread.updateMany({
        where: { id: thread.id, version: thread.version },
        data: {
          status: ThreadStatus.CLOSED,
          closedReason: ThreadClosedReason.REJECTED_BY_SML,
          closedAt: new Date(),
          version,
        },
      });
      // Changed under us (an offer just landed): leave it for SML to handle.
      if (updated.count !== 1) return false;
      if (latest) {
        await tx.quotation.update({
          where: { id: latest.id },
          data: {
            status: QuotationStatus.REJECTED,
            statusReasonText: reason,
            statusChangedAt: new Date(),
            statusChangedById: input.actor?.id ?? null,
          },
        });
      }
      return true;
    });
    if (!done) continue;
    closed.push(thread.id);

    await recordAudit({
      entity: "quote_thread",
      entityId: thread.id,
      action: "reject",
      oldValue: { status: thread.status, version: thread.version },
      newValue: {
        status: ThreadStatus.CLOSED,
        closedReason: ThreadClosedReason.REJECTED_BY_SML,
        version,
        reason,
        bookedRfqId: input.bookedRfqId,
      },
      craneId: thread.craneId,
      actor: input.actor ? asActor(input.actor) : undefined,
    });

    if (input.notify) {
      await notify(thread, await emailsForVendor(thread.vendorId, thread.rfqId), "thread_rejected", {
        reasonBlock: reason,
      });
    }
  }
  return closed;
}

/**
 * Cancellation closes every live thread — including an awarded one whose quote
 * is about to be rejected — and returns them for the email loop. A thread that
 * is already CLOSED keeps its original reason.
 */
export async function closeOpenThreadsForRfq(rfqId: string): Promise<ThreadRow[]> {
  const open = await prisma.quoteThread.findMany({
    where: {
      rfqId,
      status: { not: ThreadStatus.CLOSED },
    },
    select: THREAD_SELECT,
  });
  await prisma.quoteThread.updateMany({
    where: {
      rfqId,
      status: { not: ThreadStatus.CLOSED },
    },
    data: {
      status: ThreadStatus.CLOSED,
      closedReason: ThreadClosedReason.RFQ_CANCELLED,
      closedAt: new Date(),
      version: { increment: 1 },
    },
  });
  return open;
}

export async function notifyThreadsClosed(
  threads: ThreadRow[],
  reason?: string | null,
): Promise<void> {
  for (const thread of threads) {
    await notify(thread, await emailsForVendor(thread.vendorId, thread.rfqId), "thread_closed", {
      reasonBlock: reason ? new Raw(reason) : "",
    });
  }
}

export async function notifyThreadAwarded(threadId: string, periodText: string, total: string): Promise<void> {
  const thread = await prisma.quoteThread.findUnique({
    where: { id: threadId },
    select: THREAD_SELECT,
  });
  if (!thread) return;
  await notify(thread, await emailsForVendor(thread.vendorId, thread.rfqId), "thread_awarded", {
    totalQuotedValue: total,
    periodText,
    reasonBlock: "",
  });
}

// ---------------------------------------------------------------------------
// Compatibility delegates for the old vendor quotation routes
// ---------------------------------------------------------------------------

function legacyOfferBody(input: {
  rentalRate: number;
  rateBasis: SubmitOfferInput["rateBasis"];
  mobilisationCharges: number;
  demobilisationCharges: number;
  taxBasis: SubmitOfferInput["taxBasis"];
  availableFrom: Date | null;
  availabilityConfirmed: boolean;
  deviationText: string | null;
  remarks?: string | null;
  reason?: string | null;
  expectedVersion: number;
}) {
  return {
    rentalRate: input.rentalRate,
    rateBasis: input.rateBasis,
    mobilisationCharges: input.mobilisationCharges,
    demobilisationCharges: input.demobilisationCharges,
    taxBasis: input.taxBasis,
    availableFrom: input.availableFrom,
    availabilityConfirmed: input.availabilityConfirmed,
    deviationText: input.deviationText,
    message: input.remarks ?? input.reason ?? null,
    onBehalfOfVendor: false,
    acknowledgeWarnings: true,
    expectedVersion: input.expectedVersion,
  };
}

/** Old `/vendor/rfqs/:rfqId/quotations` POST now delegates to a thread offer. */
export async function submitThroughThread(rfqId: string, raw: unknown, actor: ActorInput) {
  const input = submitQuotationSchema.parse(raw ?? {});
  const vendorId = assertVendor(actor);
  const rfq = await prisma.rfq.findUnique({ where: { id: rfqId }, select: { status: true } });
  if (rfq) assertRfqOpen(rfq.status);
  await ensureThreadForCrane(rfqId, vendorId, input.craneId);
  const thread = await prisma.quoteThread.findUnique({
    where: { rfqId_vendorId_craneId: { rfqId, vendorId, craneId: input.craneId } },
    select: { id: true, version: true },
  });
  if (!thread) fail("That crane quote was not found", "NOT_FOUND", 404);
  return appendOffer(
    thread.id,
    actor,
    "send_quote",
    legacyOfferBody({ ...input, expectedVersion: thread.version }),
  );
}

/** Old revision POST appends the next offer on the same thread. */
export async function reviseThroughThread(quotationId: string, raw: unknown, actor: ActorInput) {
  const input = reviseQuotationSchema.parse(raw ?? {});
  const quotation = await prisma.quotation.findUnique({
    where: { id: quotationId },
    select: { threadId: true, vendorId: true, isLatest: true },
  });
  if (!quotation || quotation.vendorId !== actor.vendorId) {
    fail("That quotation was not found", "NOT_FOUND", 404);
  }
  // Revising an old version would silently branch the history.
  if (!quotation.isLatest) fail("Only the latest version can be revised", "NOT_LATEST_VERSION");
  const thread = await prisma.quoteThread.findUnique({
    where: { id: quotation.threadId },
    select: { id: true, version: true },
  });
  if (!thread) fail("That crane quote was not found", "NOT_FOUND", 404);
  return appendOffer(
    thread.id,
    actor,
    "update_offer",
    legacyOfferBody({ ...input, expectedVersion: thread.version }),
  );
}

/** Old withdrawal POST closes the thread with the same reason. */
export async function withdrawThroughThread(quotationId: string, raw: unknown, actor: ActorInput) {
  const input = withdrawQuotationSchema.parse(raw ?? {});
  const quotation = await prisma.quotation.findUnique({
    where: { id: quotationId },
    select: { threadId: true, vendorId: true },
  });
  if (!quotation || quotation.vendorId !== actor.vendorId) {
    fail("That quotation was not found", "NOT_FOUND", 404);
  }
  const thread = await prisma.quoteThread.findUnique({
    where: { id: quotation.threadId },
    select: { id: true, version: true },
  });
  if (!thread) fail("That crane quote was not found", "NOT_FOUND", 404);
  return closeThread(thread.id, actor, "withdraw", {
    expectedVersion: thread.version,
    reason: input.reason,
  });
}

/** Old preview POST reuses the thread preview. */
export async function previewThroughThread(rfqId: string, raw: unknown, actor: ActorInput) {
  const input = submitQuotationSchema.parse(raw ?? {});
  const vendorId = assertVendor(actor);
  await ensureThreadForCrane(rfqId, vendorId, input.craneId);
  const thread = await prisma.quoteThread.findUnique({
    where: { rfqId_vendorId_craneId: { rfqId, vendorId, craneId: input.craneId } },
    select: { id: true },
  });
  if (!thread) fail("That crane quote was not found", "NOT_FOUND", 404);
  return previewOffer(thread.id, actor, legacyOfferBody({ ...input, expectedVersion: 0 }));
}
