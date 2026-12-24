import { prisma } from "../lib/database";
import type { Prisma } from "../generated/prisma/client";
import { env } from "../config/env";
import { AppError } from "../middleware/errorHandler";
import { formatItemLabel } from "../lib/emailFormat";
import { findListedCity, type ListedCity } from "../lib/cityList";
import type { AuthedRequest } from "../middleware/auth";
import { recordAudit } from "./audit.service";
import { nextEnquiryNumber } from "./enquiryNumber.service";
import {
  evaluateAndStore,
  getRecommendation,
  latestMatchCounts,
  listSnapshots,
} from "./recommendation.service";
import { getLineRoute as resolveLineRoute } from "./route.service";
import { compareQuotationsForLine } from "./comparison.service";
import { cancelRfqRecord, createRfq, type Actor } from "./rfq.service";
import {
  createLineFieldPatch,
  selectedRfqLineFields,
  RFQ_HEADER_TERMS_SELECT,
} from "../lib/rfq-line-fields";
import * as trail from "./enquiryTrail.service";
import {
  createEnquirySchema,
  updateEnquirySchema,
  addLineSchema,
  updateLineSchema,
  cancelLineSchema,
  markEnquiryLostSchema,
  internalCheckSchema,
  rfqFromLineSchema,
  listEnquiriesQuerySchema,
  listRaisableLinesQuerySchema,
  recommendationQuerySchema,
  lineRouteQuerySchema,
  type CreateEnquiryInput,
  type UpdateEnquiryInput,
  type AddLineInput,
  type UpdateLineInput,
  type CancelLineInput,
  type MarkEnquiryLostInput,
  type InternalCheckInput,
  type RfqFromLineInput,
  type ListEnquiriesQuery,
  type ListRaisableLinesQuery,
} from "../validation/enquiryFields";
import {
  CoordinateSource,
  DurationUnit,
  EnquiryLineTrailStatus,
  EnquiryOverallStatus,
  QuotationStatus,
  RfqStatus,
} from "../generated/prisma/client";

/**
 * Native enquiry intake and the line-item sourcing workspace (P1).
 *
 * **One adapter point.** All creation goes through `createEnquiry(payload,
 * actor)`. The single-crane form, the bulk upload and any future caller share
 * it, so numbering, audit and the status trail cannot drift. Nothing here talks
 * to SAP.
 *
 * **The enquiry is deliberately small.** It holds the site city/state and the
 * crane requirement only. Customer details, vendor terms and the site pin are
 * owned by the RFQ, where they can be chosen per invitation; coordinates are
 * resolved there (and for recommendations) from the city and state.
 *
 * **Status is event driven.** The trail lives in `enquiryTrail.service.ts`;
 * this file calls it at the trigger points and never lets a caller set a status
 * directly.
 */

function assertInternal(actor: Actor): void {
  if (actor.role !== "admin_user" && actor.role !== "sales_user") {
    throw AppError.forbidden("Only SML staff can work with enquiries");
  }
}

function auditActor(actor: Actor): AuthedRequest["user"] {
  return {
    id: actor.id,
    email: actor.email,
    role: actor.role,
    vendorId: actor.vendorId,
  } as AuthedRequest["user"];
}

function num(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

const ENQUIRY_SELECT = {
  id: true,
  enquiryNo: true,
  enquiryDate: true,
  shipToCity: true,
  siteStateCode: true,
  overallStatus: true,
  // The terms and scopes the header shares across all of its lines.
  workingDaysPerMonth: true,
  otCharges: true,
  breakdownTerms: true,
  dieselScope: true,
  workingHoursPerDay: true,
  shift: true,
  workingHoursShift: true,
  supportCraneScope: true,
  steelMatsGroundPrepScope: true,
  ehsHrCompliance: true,
  insuranceTerms: true,
  craneAgeCriteriaYears: true,
  additionalManpowerScope: true,
  rowScope: true,
  specialRemarks: true,
  createdAt: true,
  updatedAt: true,
  siteState: { select: { name: true } },
} as const;

const LINE_SELECT = {
  id: true,
  enquiryId: true,
  lineNo: true,
  craneTypeCode: true,
  craneModel: true,
  uom: true,
  capacityT: true,
  applicationDescription: true,
  liftLoadT: true,
  liftHeightM: true,
  craneConfiguration: true,
  requiredStartDate: true,
  durationValue: true,
  durationUnit: true,
  trailStatus: true,
  closureStatus: true,
  cancelledAt: true,
  cancelReason: true,
  createdAt: true,
  updatedAt: true,
  craneType: { select: { name: true } },
} as const;

/**
 * The detail view's line, plus the RFQs raised from it.
 *
 * The enquiry screen's right-hand panel has to answer "what is the next action
 * on this line", which means knowing whether an RFQ exists and how many quotes
 * came back. Counting them here keeps the panel to one request instead of one
 * per line.
 */
const DETAIL_LINE_SELECT = {
  ...LINE_SELECT,
  rfqs: {
    select: {
      id: true,
      rfqNumber: true,
      // Crane quotes with a vendor offer, not quotation records (each counter
      // and revision is a record too).
      _count: { select: { threads: { where: { quotations: { some: { offeredBy: "VENDOR" } } } } } },
    },
    orderBy: { createdAt: "desc" },
  },
} as const;

/**
 * Rows come back as Prisma results with a handful of relations attached; the
 * views below copy them through and normalise decimals. `enquiryNo` is named
 * explicitly because the bulk import reports it back per created row.
 */
type EnquiryRow = Record<string, unknown> & { enquiryNo?: string };
type LineRow = Record<string, unknown>;

/** Decimals become numbers for the API; dates stay as dates (serialised by Express). */
export function toLineView(row: LineRow) {
  // `rfqs` is only selected on the detail screen. It is folded into two facts
  // (the latest RFQ, how many quotes are in) rather than passed through, so the
  // line payload stays the same shape everywhere it is used.
  const { rfqs, ...line } = row;
  const rfqList =
    (rfqs as
      | Array<{ id: string; rfqNumber: string; _count?: { threads?: number } }>
      | undefined) ?? [];
  const latest = rfqList[0] ?? null;

  return {
    ...line,
    capacityT: num(row.capacityT),
    liftLoadT: num(row.liftLoadT),
    liftHeightM: num(row.liftHeightM),
    durationValue: num(row.durationValue),
    craneTypeName: (row.craneType as { name: string } | null)?.name ?? null,
    rfqId: latest?.id ?? null,
    rfqNumber: latest?.rfqNumber ?? null,
    quoteCount: rfqList.reduce((sum, rfq) => sum + (rfq._count?.threads ?? 0), 0),
  };
}

export function toEnquiryView(row: EnquiryRow) {
  const lines = Array.isArray(row.lines) ? (row.lines as LineRow[]) : null;
  return {
    ...row,
    // The list embeds its lines. `toLineView` converts the Decimal fields for the
    // detail screen but also folds `rfqs` away, which the list keeps inline, so
    // convert the Decimal fields on each embedded line here instead.
    ...(lines
      ? {
          lines: lines.map((line) => ({
            ...line,
            capacityT: num(line.capacityT),
            liftLoadT: num(line.liftLoadT),
            liftHeightM: num(line.liftHeightM),
            durationValue: num(line.durationValue),
          })),
        }
      : {}),
    siteStateName: (row.siteState as { name: string } | null)?.name ?? null,
  };
}

async function stateNameOf(code: string): Promise<string> {
  const state = await prisma.state.findUnique({
    where: { code },
    select: { name: true },
  });
  if (!state) throw AppError.badRequest(`"${code}" is not a known state`);
  return state.name;
}

async function assertCraneType(code: string | null): Promise<void> {
  if (!code) return;
  const found = await prisma.craneType.findUnique({
    where: { code },
    select: { code: true },
  });
  if (!found) throw AppError.badRequest(`"${code}" is not a known crane type`);
}

/** The header columns, shared by create and update so they cannot drift. */
function headerData(input: CreateEnquiryInput | UpdateEnquiryInput) {
  return {
    shipToCity: input.shipToCity,
    siteStateCode: input.siteStateCode,
  };
}

function invalidCity(): never {
  const message = "Choose a city from the state's list";
  throw new AppError(message, 400, "INVALID_CITY", [{ path: "shipToCity", message }]);
}

/**
 * Keep the two working-hours values and the combined RFQ value in step.
 *
 * `workingHoursShift` is still what an RFQ receives; older records and sheet
 * imports that only carry the combined value must keep working. When the form
 * supplies the separate values they win, so the vendor sees the same wording
 * the enquiry captured.
 */
function normaliseTerms<T extends {
  workingHoursPerDay?: string | null;
  shift?: string | null;
  workingHoursShift?: string | null;
}>(terms: T): T {
  const parts = [terms.workingHoursPerDay, terms.shift]
    .map((part) => part?.trim())
    .filter((part): part is string => Boolean(part));
  const combined = parts.length > 0 ? parts.join(" · ") : null;
  return {
    ...terms,
    workingHoursPerDay: terms.workingHoursPerDay?.trim() || null,
    shift: terms.shift?.trim() || null,
    workingHoursShift: combined ?? (terms.workingHoursShift?.trim() || null),
  };
}

/** The terms and scopes columns the header shares, shared by create and update. */
function termsData(input: CreateEnquiryInput | UpdateEnquiryInput) {
  return normaliseTerms({
    workingDaysPerMonth: input.workingDaysPerMonth ?? null,
    otCharges: input.otCharges ?? null,
    breakdownTerms: input.breakdownTerms ?? null,
    dieselScope: input.dieselScope ?? null,
    workingHoursPerDay: input.workingHoursPerDay ?? null,
    shift: input.shift ?? null,
    workingHoursShift: input.workingHoursShift ?? null,
    supportCraneScope: input.supportCraneScope ?? null,
    steelMatsGroundPrepScope: input.steelMatsGroundPrepScope ?? null,
    ehsHrCompliance: input.ehsHrCompliance ?? null,
    insuranceTerms: input.insuranceTerms ?? null,
    craneAgeCriteriaYears: input.craneAgeCriteriaYears ?? null,
    additionalManpowerScope: input.additionalManpowerScope ?? null,
    rowScope: input.rowScope ?? null,
    specialRemarks: input.specialRemarks ?? null,
  });
}

// --- create / update ------------------------------------------------------

/** The adapter point (P1 section 1). Nothing else creates an enquiry. */
export async function createEnquiry(raw: unknown, actor: Actor) {
  assertInternal(actor);
  const input = createEnquirySchema.parse(raw);
  await stateNameOf(input.siteStateCode);
  for (const line of input.lines) await assertCraneType(line.craneTypeCode);

  // The city is a choice from the state's listed towns, not free text; the
  // list's canonical spelling is what gets stored.
  const listed = findListedCity(input.siteStateCode, input.shipToCity);
  if (!listed) invalidCity();

  const enquiryNo = await nextEnquiryNumber();

  const row = await prisma.enquiry.create({
    data: {
      enquiryNo,
      // No date given: today's date in India, stored as that calendar day (a
      // late-evening enquiry must not read as the previous day in UTC).
      enquiryDate: input.enquiryDate ?? new Date(`${new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" })}T00:00:00.000Z`),
      createdById: actor.id,
      ...headerData(input),
      ...termsData(input),
      shipToCity: listed.name,
      lines: {
        create: input.lines.map((line, index) => ({
          ...line,
          lineNo: index + 1,
        })),
      },
    },
    select: {
      ...ENQUIRY_SELECT,
      lines: { select: DETAIL_LINE_SELECT, orderBy: { lineNo: "asc" } },
    },
  });

  await recordAudit({
    entity: "enquiry",
    entityId: row.id,
    action: "create",
    newValue: { enquiryNo, lines: input.lines.length },
    actor: auditActor(actor),
  });

  await trail.recomputeRollup(row.id, actor);
  return toEnquiryDetailView(row as unknown as EnquiryRow);
}

export async function updateEnquiry(enquiryId: string, raw: unknown, actor: Actor) {
  assertInternal(actor);
  const input: UpdateEnquiryInput = updateEnquirySchema.parse(raw);

  const existing = await prisma.enquiry.findUnique({
    where: { id: enquiryId },
    select: {
      id: true,
      shipToCity: true,
      siteStateCode: true,
      overallStatus: true,
      lines: { select: { trailStatus: true } },
    },
  });
  if (!existing) throw AppError.notFound("That enquiry does not exist");
  if (existing.overallStatus === EnquiryOverallStatus.LOST) {
    throw AppError.conflict("This enquiry is lost, so it can no longer be edited");
  }
  // Once every line has reached an outcome (award or closure), the enquiry is
  // a settled record: editing it — or its shared terms — would rewrite what
  // the awarded RFQ and the vendor were told. It is locked from here on.
  if (existing.overallStatus === EnquiryOverallStatus.FULLY_FINALISED) {
    throw AppError.conflict(
      "This enquiry is fully finalised — every line has reached an outcome, so it can no longer be edited",
    );
  }
  // A booked crane is going to this site; moving the site would leave it behind.
  const siteChanged =
    input.shipToCity.trim() !== existing.shipToCity ||
    input.siteStateCode !== existing.siteStateCode;
  if (siteChanged && existing.lines.some((line) => isBookedLine(line.trailStatus))) {
    throw AppError.conflict(
      "A crane is already booked for this site, so the site city and state can no longer be changed",
    );
  }
  await stateNameOf(input.siteStateCode);

  // An unchanged legacy city keeps its stored spelling; a city moved to must
  // come from the state's list.
  let shipToCity = existing.shipToCity;
  if (siteChanged) {
    const listed = findListedCity(input.siteStateCode, input.shipToCity);
    if (!listed) invalidCity();
    shipToCity = listed.name;
  }

  await prisma.enquiry.update({
    where: { id: enquiryId },
    data: {
      shipToCity,
      siteStateCode: input.siteStateCode,
      ...termsData(input),
    },
  });

  await recordAudit({
    entity: "enquiry",
    entityId: enquiryId,
    action: "update",
    oldValue: {
      shipToCity: existing.shipToCity,
      siteStateCode: existing.siteStateCode,
    },
    newValue: { shipToCity, siteStateCode: input.siteStateCode },
    actor: auditActor(actor),
  });

  return getEnquiryDetail(enquiryId, actor);
}

// --- reads ----------------------------------------------------------------

/**
 * A line as the list screen needs it: how many cranes, where it is in the trail,
 * and whether any RFQ or quote exists. Kept narrow on purpose — the list must
 * not drag every template field of every line across the wire.
 */
const LIST_LINE_SELECT = {
  id: true,
  trailStatus: true,
  requiredStartDate: true,
  cancelledAt: true,
  applicationDescription: true,
  capacityT: true,
  craneType: { select: { name: true } },
  rfqs: {
    select: {
      id: true,
      // Crane quotes with a vendor offer, not quotation records (each counter
      // and revision is a record too).
      _count: { select: { threads: { where: { quotations: { some: { offeredBy: "VENDOR" } } } } } },
      // Ids only: the list's "Last activity" looks these up in the audit log.
      quotations: { select: { id: true } },
      threads: { select: { id: true } },
    },
  },
} as const;

interface ListLineRow {
  id?: string;
  trailStatus: EnquiryLineTrailStatus;
  requiredStartDate: Date | string | null;
  cancelledAt: Date | null;
  applicationDescription: string | null;
  capacityT?: number | { toString(): string } | null;
  craneType?: { name: string } | null;
  rfqs: Array<{
    id: string;
    _count?: { threads?: number };
    quotations?: Array<{ id: string }>;
    threads?: Array<{ id: string }>;
  }>;
}

/** The list's "Last activity" cell: the newest meaningful audit event. */
export interface EnquiryLastActivity {
  at: Date;
  entity: string;
  action: string;
  actorName: string | null;
  actorRole: string | null;
}

/**
 * Audit actions that are bookkeeping, not something a person did: the line
 * trail moves and the enquiry status roll-up always follow a real event, which
 * is the one worth showing.
 */
const SILENT_AUDIT_ACTIONS = ["trail", "rollup"];

/**
 * The newest audit event per enquiry, across the enquiry, its lines, their
 * RFQs, the quotations on those RFQs and the quote threads (counters,
 * acceptances and closes are audited on the thread) — the same scope as the
 * History page.
 *
 * One query: `DISTINCT ON` keeps the newest row per audited object, and the
 * per-enquiry maximum is taken here. Uses the (entity, entityId) index.
 */
async function lastActivityByEnquiry(
  rows: Array<{ id: string; lines: ListLineRow[] }>,
): Promise<Map<string, EnquiryLastActivity>> {
  const owner = new Map<string, string>();
  for (const row of rows) {
    owner.set(row.id, row.id);
    for (const line of row.lines) {
      if (line.id) owner.set(line.id, row.id);
      for (const rfq of line.rfqs) {
        owner.set(rfq.id, row.id);
        for (const quotation of rfq.quotations ?? []) owner.set(quotation.id, row.id);
        // Counters, acceptances and closes are audited on the quote thread,
        // so its id must reach the audit lookup too.
        for (const thread of rfq.threads ?? []) owner.set(thread.id, row.id);
      }
    }
  }
  const result = new Map<string, EnquiryLastActivity>();
  const ids = [...owner.keys()];
  if (ids.length === 0) return result;

  const events = await prisma.$queryRaw<
    Array<{
      entity: string;
      entityId: string;
      action: string;
      actorName: string | null;
      actorRole: string | null;
      createdAt: Date;
    }>
  >`
    SELECT DISTINCT ON ("entityId")
      "entity", "entityId", "action", "actorName", "actorRole", "createdAt"
    FROM "audit_logs"
    WHERE "entity" IN ('enquiry', 'enquiry_line', 'rfq', 'quotation', 'quote_thread')
      AND "entityId" = ANY(${ids})
      AND "action" <> ALL(${SILENT_AUDIT_ACTIONS})
    ORDER BY "entityId", "createdAt" DESC
  `;

  for (const event of events) {
    const enquiryId = owner.get(event.entityId);
    if (!enquiryId) continue;
    const current = result.get(enquiryId);
    if (!current || event.createdAt > current.at) {
      result.set(enquiryId, {
        at: event.createdAt,
        entity: event.entity,
        action: event.action,
        actorName: event.actorName,
        actorRole: event.actorRole,
      });
    }
  }
  return result;
}

/**
 * The list's "Requirement" cell: the live lines grouped by crane type and
 * capacity, largest group first, so sales can read what is being sourced
 * without opening the enquiry.
 */
function requirementMixOf(lines: ListLineRow[]): Array<{
  craneTypeName: string | null;
  capacityT: number | null;
  count: number;
}> {
  const groups = new Map<string, { craneTypeName: string | null; capacityT: number | null; count: number }>();
  for (const line of lines) {
    if (line.cancelledAt) continue;
    const craneTypeName = line.craneType?.name ?? null;
    const capacityT = line.capacityT == null ? null : Number(line.capacityT);
    const key = `${craneTypeName ?? ""}|${capacityT ?? ""}`;
    const group = groups.get(key);
    if (group) group.count += 1;
    else groups.set(key, { craneTypeName, capacityT, count: 1 });
  }
  return [...groups.values()].sort(
    (a, b) => b.count - a.count || (b.capacityT ?? 0) - (a.capacityT ?? 0),
  );
}

/** A line is sourced once a vendor is chosen for it. */
const SOURCED_TRAIL_STATUSES: EnquiryLineTrailStatus[] = [
  EnquiryLineTrailStatus.VENDOR_FINALISED,
  EnquiryLineTrailStatus.BOOKED,
  EnquiryLineTrailStatus.FULFILLED_INTERNALLY,
];

/**
 * Lines whose crane is settled (the screen reads all of these as "Booked"). A
 * booked crane and its RFQ depend on the line as it is, so it can no longer be
 * edited or cancelled, and its enquiry can no longer be marked lost.
 */
const BOOKED_TRAIL_STATUSES: EnquiryLineTrailStatus[] = [
  ...SOURCED_TRAIL_STATUSES,
  EnquiryLineTrailStatus.CLOSED,
];

function isBookedLine(status: EnquiryLineTrailStatus): boolean {
  return BOOKED_TRAIL_STATUSES.includes(status);
}

/**
 * Progress is measured in lines: the enquiry no longer carries a quantity, so
 * one requirement line is one crane to source.
 */
function metricsOf(lines: ListLineRow[]) {
  const live = lines.filter((line) => !line.cancelledAt);
  const craneCount = live.length;
  const sourcedCranes = live.filter((line) =>
    SOURCED_TRAIL_STATUSES.includes(line.trailStatus),
  ).length;
  const rfqCount = live.reduce((sum, line) => sum + line.rfqs.length, 0);
  const quoteCount = live.reduce(
    (sum, line) =>
      sum + line.rfqs.reduce((n, rfq) => n + (rfq._count?.threads ?? 0), 0),
    0,
  );
  const upcoming = live
    .filter(
      (line) =>
        !SOURCED_TRAIL_STATUSES.includes(line.trailStatus) && line.requiredStartDate,
    )
    .map((line) => new Date(line.requiredStartDate as string).getTime())
    .filter((value) => Number.isFinite(value));
  const starts = live
    .filter((line) => line.requiredStartDate)
    .map((line) => new Date(line.requiredStartDate as string).getTime())
    .filter((value) => Number.isFinite(value));

  const sourcedLines = live.filter((line) => SOURCED_TRAIL_STATUSES.includes(line.trailStatus));

  return {
    lineCount: lines.length,
    craneCount,
    sourcedCranes,
    // A segment per line is drawn from this, so it has to be lines, not cranes.
    sourcedLineCount: sourcedLines.length,
    sourcedPercent: craneCount === 0 ? 0 : Math.round((sourcedCranes / craneCount) * 100),
    rfqCount,
    quoteCount,
    // The list's Start date column: sourced lines keep their start date too.
    startDate: starts.length ? new Date(Math.min(...starts)) : null,
    // Only unsourced work needs a start warning or a "Starts by" nudge.
    nextUnsourcedStart: upcoming.length ? new Date(Math.min(...upcoming)) : null,
  };
}

/** The four KPI buckets, plus lost. Mutually exclusive, checked in this order. */
export type EnquiryBucket = "pending" | "awaiting" | "quotes" | "finalised" | "lost";

function bucketOf(
  status: EnquiryOverallStatus,
  metrics: ReturnType<typeof metricsOf>,
  lines: ListLineRow[],
): EnquiryBucket {
  if (status === EnquiryOverallStatus.LOST) return "lost";
  const live = lines.filter((line) => !line.cancelledAt);
  if (live.length > 0 && live.every((line) => SOURCED_TRAIL_STATUSES.includes(line.trailStatus))) {
    return "finalised";
  }
  if (metrics.quoteCount > 0) return "quotes";
  if (metrics.rfqCount > 0) return "awaiting";
  return "pending";
}

function stageCountsOf(lines: Array<{ trailStatus: unknown }>) {
  const counts: Record<string, number> = {};
  for (const line of lines) {
    const status = String(line.trailStatus);
    counts[status] = (counts[status] ?? 0) + 1;
  }
  return {
    total: lines.length,
    byStage: counts,
    pendingSourcing:
      lines.filter(
        (l) =>
          l.trailStatus === EnquiryLineTrailStatus.NEW ||
          l.trailStatus === EnquiryLineTrailStatus.AVAILABILITY_CHECK ||
          l.trailStatus === EnquiryLineTrailStatus.VENDOR_SHORTLISTED,
      ).length,
    rfqSent:
      (counts[EnquiryLineTrailStatus.RFQ_SENT] ?? 0) +
      (counts[EnquiryLineTrailStatus.AWAITING_QUOTES] ?? 0),
    quotesReceived:
      (counts[EnquiryLineTrailStatus.QUOTES_RECEIVED] ?? 0) +
      (counts[EnquiryLineTrailStatus.UNDER_EVALUATION] ?? 0),
    finalised:
      (counts[EnquiryLineTrailStatus.VENDOR_FINALISED] ?? 0) +
      (counts[EnquiryLineTrailStatus.BOOKED] ?? 0) +
      (counts[EnquiryLineTrailStatus.FULFILLED_INTERNALLY] ?? 0),
    closed:
      (counts[EnquiryLineTrailStatus.CLOSED] ?? 0) +
      (counts[EnquiryLineTrailStatus.CANCELLED] ?? 0),
  };
}

function toEnquiryDetailView(row: EnquiryRow) {
  const lines = ((row.lines as LineRow[] | undefined) ?? []);
  return {
    ...toEnquiryView(row),
    lines: lines.map((line) => toLineView(line)),
    summary: stageCountsOf(lines as Array<{ trailStatus: unknown }>),
  };
}

/** Search words for the five stored overall statuses; both spellings included. */
const STATUS_SEARCH_WORDS: Record<EnquiryOverallStatus, string> = {
  RECEIVED_PENDING_SOURCING: "received pending sourcing",
  PARTIALLY_QUOTED: "partially quoted",
  PARTIALLY_FINALISED: "partially finalised finalized",
  FULLY_FINALISED: "fully finalised finalized",
  LOST: "lost",
};

function normaliseSearch(value: string): string {
  return value
    .toLowerCase()
    .replace(/[_—–-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function statusesMatchingSearch(search: string): EnquiryOverallStatus[] {
  const term = normaliseSearch(search);
  if (!term) return [];
  return (Object.keys(STATUS_SEARCH_WORDS) as EnquiryOverallStatus[]).filter((status) =>
    normaliseSearch(`${status} ${STATUS_SEARCH_WORDS[status]}`).includes(term),
  );
}

export async function listEnquiries(rawQuery: unknown, actor: Actor) {
  assertInternal(actor);
  const query: ListEnquiriesQuery = listEnquiriesQuerySchema.parse(rawQuery ?? {});
  const matchedStatuses = query.search ? statusesMatchingSearch(query.search) : [];

  const rows = await prisma.enquiry.findMany({
    where: {
      ...(query.status ? { overallStatus: query.status } : {}),
      ...(query.stateCode ? { siteStateCode: query.stateCode } : {}),
      ...(query.from || query.to
        ? {
            enquiryDate: {
              ...(query.from ? { gte: query.from } : {}),
              ...(query.to ? { lte: query.to } : {}),
            },
          }
        : {}),
      ...(query.search
        ? {
            // Search follows the visible table fields: number, state, city and
            // the stored overall status. It deliberately does not reach into
            // line descriptions or RFQ data.
            OR: [
              { enquiryNo: { contains: query.search, mode: "insensitive" as const } },
              {
                siteState: {
                  is: { name: { contains: query.search, mode: "insensitive" as const } },
                },
              },
              { siteStateCode: { contains: query.search, mode: "insensitive" as const } },
              { shipToCity: { contains: query.search, mode: "insensitive" as const } },
              ...(matchedStatuses.length > 0 ? [{ overallStatus: { in: matchedStatuses } }] : []),
            ],
          }
        : {}),
    },
    select: {
      ...ENQUIRY_SELECT,
      lines: { select: LIST_LINE_SELECT, orderBy: { lineNo: "asc" } },
      createdBy: { select: { id: true, fullName: true, email: true } },
    },
    orderBy: [{ enquiryDate: "desc" }, { createdAt: "desc" }],
  });

  const activity = await lastActivityByEnquiry(
    rows.map((row) => ({ id: row.id, lines: (row.lines ?? []) as ListLineRow[] })),
  );

  const mapped = rows.map((row) => {
    const lines = (row.lines ?? []) as ListLineRow[];
    const metrics = metricsOf(lines);
    return {
      ...toEnquiryView(row as unknown as EnquiryRow),
      ...metrics,
      bucket: bucketOf(row.overallStatus, metrics, lines),
      // The card's second line. The enquiry has no project field, so the first
      // line's application description stands in for it — it is what the work
      // is, and it is already written by whoever raised the enquiry.
      project:
        lines.find((line) => !line.cancelledAt && line.applicationDescription)
          ?.applicationDescription ?? null,
      summary: stageCountsOf(lines),
      requirement: requirementMixOf(lines),
      lastActivity: activity.get(row.id) ?? null,
      // Who raised it, so a team lead can see ownership at a glance and a
      // salesperson can narrow the list to their own book.
      raisedBy: row.createdBy
        ? {
            id: row.createdBy.id,
            name: row.createdBy.fullName || row.createdBy.email.split("@")[0],
          }
        : null,
    };
  });

  // "Soonest start" and "least progress" are orderings over computed values, so
  // they are applied after the read rather than pushed into the query.
  if (query.sort === "startDate") {
    mapped.sort((a, b) => {
      const left = a.startDate?.getTime() ?? Number.POSITIVE_INFINITY;
      const right = b.startDate?.getTime() ?? Number.POSITIVE_INFINITY;
      return left - right;
    });
  } else if (query.sort === "progress") {
    mapped.sort((a, b) => a.sourcedPercent - b.sourcedPercent);
  }

  return mapped;
}

/**
 * The enquiry screen's KPI cards.
 *
 * Computed over every enquiry the caller may see, not over the filtered list —
 * a KPI that changes when a filter is applied is a filter, not a KPI. The
 * buckets are mutually exclusive (see `bucketOf`), so they add up.
 */
export async function enquirySummary(actor: Actor) {
  assertInternal(actor);

  const rows = await prisma.enquiry.findMany({
    select: {
      overallStatus: true,
      enquiryDate: true,
      lines: { select: LIST_LINE_SELECT },
    },
  });

  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);

  const counts = {
    total: rows.length,
    active: 0,
    pendingSourcing: 0,
    awaitingQuotes: 0,
    quotesIn: 0,
    finalised: 0,
    lost: 0,
    raisedToday: 0,
    /** The KPI card's delta: how many of each bucket arrived today. */
    raisedTodayByBucket: {
      pending: 0,
      awaiting: 0,
      quotes: 0,
      finalised: 0,
      lost: 0,
    } as Record<EnquiryBucket, number>,
    /** Exact overall-status counts for the status KPI cards. */
    byStatus: {
      [EnquiryOverallStatus.RECEIVED_PENDING_SOURCING]: 0,
      [EnquiryOverallStatus.PARTIALLY_QUOTED]: 0,
      [EnquiryOverallStatus.PARTIALLY_FINALISED]: 0,
      [EnquiryOverallStatus.FULLY_FINALISED]: 0,
      [EnquiryOverallStatus.LOST]: 0,
    } as Record<EnquiryOverallStatus, number>,
    /** The same per-status split, limited to enquiries raised today. */
    raisedTodayByStatus: {
      [EnquiryOverallStatus.RECEIVED_PENDING_SOURCING]: 0,
      [EnquiryOverallStatus.PARTIALLY_QUOTED]: 0,
      [EnquiryOverallStatus.PARTIALLY_FINALISED]: 0,
      [EnquiryOverallStatus.FULLY_FINALISED]: 0,
      [EnquiryOverallStatus.LOST]: 0,
    } as Record<EnquiryOverallStatus, number>,
  };

  for (const row of rows) {
    const lines = (row.lines ?? []) as ListLineRow[];
    const bucket = bucketOf(row.overallStatus, metricsOf(lines), lines);
    counts.byStatus[row.overallStatus] += 1;
    if (bucket === "lost") counts.lost += 1;
    else counts.active += 1;
    if (bucket === "pending") counts.pendingSourcing += 1;
    if (bucket === "awaiting") counts.awaitingQuotes += 1;
    if (bucket === "quotes") counts.quotesIn += 1;
    if (bucket === "finalised") counts.finalised += 1;
    if (new Date(row.enquiryDate) >= startOfToday) {
      counts.raisedToday += 1;
      counts.raisedTodayByBucket[bucket] += 1;
      counts.raisedTodayByStatus[row.overallStatus] += 1;
    }
  }

  return counts;
}

/**
 * Lines for two different pickers.
 *
 * `raise` (the default) is the RFQ creation list: a line must have crane type
 * and capacity, no RFQ yet, and must not be cancelled or fulfilled internally.
 * `discovery` is Find cranes: it also shows lines that already carry an RFQ, as
 * long as the line is still ongoing and its enquiry has not reached LOST or
 * FULLY_FINALISED. The customer block is deliberately not selected: this list
 * is only used to choose a line, and there is no reason to carry the customer's
 * name into a second screen.
 */
export async function listRaisableLines(rawQuery: unknown, actor: Actor) {
  assertInternal(actor);
  const query: ListRaisableLinesQuery = listRaisableLinesQuerySchema.parse(
    rawQuery ?? {},
  );
  // Find cranes needs ongoing lines even after an RFQ has gone out; the RFQ
  // creation picker must never offer a line that already carries one.
  const discovery = query.scope === "discovery";

  const rows = await prisma.enquiryLineItem.findMany({
    where: {
      cancelledAt: null,
      ...(discovery
        ? {
            // LOST and FULLY_FINALISED enquiries have no sourcing left to do.
            enquiry: {
              overallStatus: {
                in: [
                  EnquiryOverallStatus.RECEIVED_PENDING_SOURCING,
                  EnquiryOverallStatus.PARTIALLY_QUOTED,
                  EnquiryOverallStatus.PARTIALLY_FINALISED,
                ],
              },
            },
          }
        : { rfqs: { none: {} } }),
      trailStatus: {
        in: [
          EnquiryLineTrailStatus.NEW,
          EnquiryLineTrailStatus.AVAILABILITY_CHECK,
          EnquiryLineTrailStatus.VENDOR_SHORTLISTED,
          EnquiryLineTrailStatus.RFQ_SENT,
          EnquiryLineTrailStatus.AWAITING_QUOTES,
          EnquiryLineTrailStatus.QUOTES_RECEIVED,
          EnquiryLineTrailStatus.UNDER_EVALUATION,
        ],
      },
      craneTypeCode: { not: null },
      capacityT: { not: null },
      ...(query.search
        ? {
            OR: [
              {
                enquiry: {
                  enquiryNo: { contains: query.search, mode: "insensitive" as const },
                },
              },
              {
                craneType: {
                  name: { contains: query.search, mode: "insensitive" as const },
                },
              },
              { craneTypeCode: { contains: query.search, mode: "insensitive" as const } },
            ],
          }
        : {}),
    },
    select: {
      id: true,
      enquiryId: true,
      lineNo: true,
      craneTypeCode: true,
      capacityT: true,
      requiredStartDate: true,
      durationValue: true,
      durationUnit: true,
      trailStatus: true,
      craneType: { select: { name: true } },
      enquiry: {
        select: {
          enquiryNo: true,
          shipToCity: true,
          siteState: { select: { name: true } },
        },
      },
      _count: { select: { rfqs: true } },
    },
    orderBy: [{ createdAt: "desc" }, { lineNo: "asc" }],
    take: 200,
  });

  // Find cranes shows how many cranes fit each line before it is opened.
  const matchCounts = discovery
    ? await latestMatchCounts(rows.map((row) => ({ id: row.id, capacityT: num(row.capacityT) })))
    : null;

  return rows.map((row) => ({
    id: row.id,
    enquiryId: row.enquiryId,
    enquiryNo: row.enquiry.enquiryNo,
    lineNo: row.lineNo,
    craneTypeCode: row.craneTypeCode,
    craneTypeName: row.craneType?.name ?? null,
    capacityT: num(row.capacityT),
    requiredStartDate: row.requiredStartDate,
    startDateTbc: row.requiredStartDate === null,
    // The requirement summary in the line panel needs the hire length.
    durationValue: num(row.durationValue),
    durationUnit: row.durationUnit,
    shipToCity: row.enquiry.shipToCity,
    siteStateName: row.enquiry.siteState?.name ?? null,
    trailStatus: row.trailStatus,
    rfqCount: row._count.rfqs,
    /** Cranes in the latest stored shortlist, split by tonnage; null when never evaluated. */
    match: matchCounts?.get(row.id) ?? null,
  }));
}

export async function getEnquiryDetail(enquiryId: string, actor: Actor) {
  assertInternal(actor);
  const row = await prisma.enquiry.findUnique({
    where: { id: enquiryId },
    select: {
      ...ENQUIRY_SELECT,
      lines: { select: DETAIL_LINE_SELECT, orderBy: { lineNo: "asc" } },
    },
  });
  if (!row) throw AppError.notFound("That enquiry does not exist");
  return toEnquiryDetailView(row as unknown as EnquiryRow);
}

// --- lines ----------------------------------------------------------------

async function loadLine(lineId: string): Promise<{
  id: string;
  enquiryId: string;
  lineNo: number;
  craneTypeCode: string | null;
  capacityT: unknown;
  trailStatus: EnquiryLineTrailStatus;
}> {
  const line = await prisma.enquiryLineItem.findUnique({
    where: { id: lineId },
    select: {
      id: true,
      enquiryId: true,
      lineNo: true,
      craneTypeCode: true,
      capacityT: true,
      trailStatus: true,
    },
  });
  if (!line) throw AppError.notFound("That enquiry item does not exist");
  return line;
}

export async function addLine(enquiryId: string, raw: unknown, actor: Actor) {
  assertInternal(actor);
  const input: AddLineInput = addLineSchema.parse(raw);
  await assertCraneType(input.craneTypeCode);

  const enquiry = await prisma.enquiry.findUnique({
    where: { id: enquiryId },
    select: { id: true, overallStatus: true },
  });
  if (!enquiry) throw AppError.notFound("That enquiry does not exist");
  if (enquiry.overallStatus === EnquiryOverallStatus.LOST) {
    throw AppError.conflict("This enquiry is lost, so lines can no longer be added");
  }
  if (enquiry.overallStatus === EnquiryOverallStatus.FULLY_FINALISED) {
    throw AppError.conflict(
      "This enquiry is fully finalised, so lines can no longer be added",
    );
  }

  const last = await prisma.enquiryLineItem.findFirst({
    where: { enquiryId },
    orderBy: { lineNo: "desc" },
    select: { lineNo: true },
  });

  const row = await prisma.enquiryLineItem.create({
    data: { ...input, enquiryId, lineNo: (last?.lineNo ?? 0) + 1 },
    select: LINE_SELECT,
  });

  await recordAudit({
    entity: "enquiry_line",
    entityId: row.id,
    action: "create",
    newValue: { enquiryId, lineNo: row.lineNo },
    actor: auditActor(actor),
  });
  await trail.recomputeRollup(enquiryId, actor);
  return toLineView(row as unknown as LineRow);
}

export async function updateLine(lineId: string, raw: unknown, actor: Actor) {
  assertInternal(actor);
  const input: UpdateLineInput = updateLineSchema.parse(raw);
  const line = await loadLine(lineId);
  if (line.trailStatus === EnquiryLineTrailStatus.CANCELLED) {
    throw AppError.conflict("This line is cancelled, so it can no longer be edited");
  }
  if (isBookedLine(line.trailStatus)) {
    throw AppError.conflict("A crane is booked on this line, so it can no longer be edited");
  }
  await assertCraneType(input.craneTypeCode);
  // A changed start date must be today or later; an unchanged one is kept as is.
  const stored = await prisma.enquiryLineItem.findUnique({ where: { id: lineId }, select: { requiredStartDate: true } });
  const oldDay = stored?.requiredStartDate ? stored.requiredStartDate.toISOString().slice(0, 10) : null;
  const newDay = input.requiredStartDate.toISOString().slice(0, 10);
  if (newDay !== oldDay && newDay < new Date().toISOString().slice(0, 10)) {
    throw new AppError("Validation failed", 400, "VALIDATION_ERROR", [
      { path: "requiredStartDate", message: "The required start date must be today or later" },
    ]);
  }

  const row = await prisma.enquiryLineItem.update({
    where: { id: lineId },
    data: { ...input },
    select: LINE_SELECT,
  });

  await recordAudit({
    entity: "enquiry_line",
    entityId: lineId,
    action: "update",
    actor: auditActor(actor),
  });
  return toLineView(row as unknown as LineRow);
}

export async function cancelLine(lineId: string, raw: unknown, actor: Actor) {
  assertInternal(actor);
  const input: CancelLineInput = cancelLineSchema.parse(raw);
  const line = await loadLine(lineId);
  if (isBookedLine(line.trailStatus)) {
    throw AppError.conflict("A crane is booked on this line, so it can no longer be cancelled");
  }
  await trail.onCancelledLine(lineId, actor, input.reason);
  return toLineView(
    (await prisma.enquiryLineItem.findUnique({ where: { id: lineId }, select: LINE_SELECT })) as LineRow,
  );
}

/**
 * Explicitly lose a whole enquiry. This is the one bulk terminal action: lines
 * go through the same trail helper as a single-line cancel, RFQs through the
 * same cancellation write as a single-RFQ cancel, and every still-open quote is
 * rejected with the reason on the row. The trail helper recomputes the roll-up,
 * so the header cannot disagree with its lines. Every write carries the reason
 * into the audit trail.
 */
export async function markEnquiryLost(enquiryId: string, raw: unknown, actor: Actor) {
  assertInternal(actor);
  const input: MarkEnquiryLostInput = markEnquiryLostSchema.parse(raw);
  const enquiry = await prisma.enquiry.findUnique({
    where: { id: enquiryId },
    select: {
      id: true,
      enquiryNo: true,
      overallStatus: true,
      lines: { select: { id: true, lineNo: true, cancelledAt: true, trailStatus: true } },
    },
  });
  if (!enquiry) throw AppError.notFound("That enquiry does not exist");
  if (enquiry.overallStatus === EnquiryOverallStatus.LOST) {
    throw AppError.conflict("This enquiry is already lost");
  }
  // Losing the enquiry cancels every line and RFQ, which would strand a booked
  // crane. Lines still open can be cancelled one by one instead.
  const booked = enquiry.lines.filter((line) => isBookedLine(line.trailStatus));
  if (booked.length > 0) {
    const which = booked.map((line) => formatItemLabel(line.lineNo)).join(", ");
    throw AppError.conflict(
      `A crane is booked on ${which}, so this enquiry can't be marked lost. Cancel the items that are still open instead.`,
    );
  }

  // Match by the native line link and by enquiry number: older RFQs carry only
  // the SAP pair, and "every RFQ on this enquiry" has to include them too.
  const rfqs = await prisma.rfq.findMany({
    where: {
      OR: [
        { enquiryLineId: { in: enquiry.lines.map((line) => line.id) } },
        { enquiryNo: enquiry.enquiryNo },
      ],
    },
    select: { id: true, status: true },
  });

  let cancelledLines = 0;
  for (const line of enquiry.lines) {
    if (line.cancelledAt) continue;
    await trail.onCancelledLine(line.id, actor, input.reason);
    cancelledLines += 1;
  }

  let cancelledRfqs = 0;
  let notified = 0;
  for (const rfq of rfqs) {
    if (rfq.status === RfqStatus.CANCELLED) continue;
    const result = await cancelRfqRecord(rfq.id, input.reason, actor);
    cancelledRfqs += 1;
    notified += result.notified;
  }

  const rfqIds = rfqs.map((rfq) => rfq.id);
  const openQuotations = rfqIds.length
    ? await prisma.quotation.findMany({
        where: {
          rfqId: { in: rfqIds },
          status: { in: [QuotationStatus.SUBMITTED, QuotationStatus.AWARDED] },
        },
        select: { id: true, status: true },
      })
    : [];

  for (const quotation of openQuotations) {
    await prisma.quotation.update({
      where: { id: quotation.id },
      data: {
        status: QuotationStatus.REJECTED,
        statusReasonCode: "ENQUIRY_LOST",
        statusReasonText: input.reason,
        statusChangedAt: new Date(),
        statusChangedById: actor.id,
      },
    });
    await recordAudit({
      entity: "quotation",
      entityId: quotation.id,
      action: "mark_lost",
      oldValue: { status: quotation.status },
      newValue: { status: QuotationStatus.REJECTED, reason: input.reason },
      actor: auditActor(actor),
    });
  }

  // The trail helpers recompute the roll-up as lines change, but an enquiry with
  // no live lines (or no lines at all) needs the header set explicitly. The
  // reason is audited here too, so it is visible even when nothing else was open.
  const latest = await prisma.enquiry.findUnique({
    where: { id: enquiryId },
    select: { overallStatus: true },
  });
  if (latest && latest.overallStatus !== EnquiryOverallStatus.LOST) {
    await prisma.enquiry.update({
      where: { id: enquiryId },
      data: { overallStatus: EnquiryOverallStatus.LOST },
    });
    await recordAudit({
      entity: "enquiry",
      entityId: enquiry.id,
      action: "mark_lost",
      oldValue: { overallStatus: latest.overallStatus },
      newValue: { overallStatus: EnquiryOverallStatus.LOST, reason: input.reason },
      actor: auditActor(actor),
    });
  }

  return {
    status: EnquiryOverallStatus.LOST,
    cancelledLines,
    cancelledRfqs,
    closedQuotations: openQuotations.length,
    notified,
  };
}

/**
 * The manual internal availability check (P1 section 5). There is no SML fleet
 * in this platform, so this records the CR team's manual outcome rather than a
 * machine match: either internal means can meet the requirement (the line is
 * Fulfilled internally) or they cannot.
 */
export async function recordInternalCheck(lineId: string, raw: unknown, actor: Actor) {
  assertInternal(actor);
  const input: InternalCheckInput = internalCheckSchema.parse(raw);
  await loadLine(lineId);

  if (input.outcome === "FULFILLED_INTERNALLY") {
    await trail.onFulfilledInternally(lineId, actor, input.notes);
  } else {
    await trail.onAvailabilityCheck(lineId, actor);
    await recordAudit({
      entity: "enquiry_line",
      entityId: lineId,
      action: "internal_check_unavailable",
      newValue: { notes: input.notes },
      actor: auditActor(actor),
    });
  }

  return toLineView(
    (await prisma.enquiryLineItem.findUnique({ where: { id: lineId }, select: LINE_SELECT })) as LineRow,
  );
}

export async function markUnderEvaluation(lineId: string, actor: Actor) {
  assertInternal(actor);
  await loadLine(lineId);
  await trail.onUnderEvaluation(lineId, actor);
  return toLineView(
    (await prisma.enquiryLineItem.findUnique({ where: { id: lineId }, select: LINE_SELECT })) as LineRow,
  );
}

// --- RFQ from a line ------------------------------------------------------

/**
 * Raise an RFQ from an enquiry item (P1 section 2).
 *
 * Prefills from the line and the enquiry's city/state. The RFQ is a snapshot;
 * later edits to the line do not rewrite it. Coordinates are resolved by
 * `createRfq` from the city and state, since the enquiry holds no site pin.
 *
 * `includeFields` narrows which optional line fields are copied. Core sourcing
 * facts are always sent; the caller's selection decides the rest, so a vendor
 * never sees a requirement SML chose not to share. Omitting the selection keeps
 * the original copy-everything behaviour for older callers.
 */
export async function createRfqFromLine(lineId: string, raw: unknown, actor: Actor) {
  assertInternal(actor);
  const input: RfqFromLineInput = rfqFromLineSchema.parse(raw);

  const line = await prisma.enquiryLineItem.findUnique({
    where: { id: lineId },
    select: {
      ...LINE_SELECT,
      enquiry: {
        select: {
          enquiryNo: true,
          shipToCity: true,
          siteStateCode: true,
          ...RFQ_HEADER_TERMS_SELECT,
        },
      },
    },
  });
  if (!line) throw AppError.notFound("That enquiry item does not exist");
  if (!line.craneTypeCode || num(line.capacityT) === null) {
    throw AppError.badRequest(
      "This line needs a crane type and capacity before an RFQ can be raised from it",
    );
  }
  // A line whose start date has passed has no job left to quote for: the RFQ
  // cannot be raised until the start date is moved to today or later.
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  if (line.requiredStartDate && line.requiredStartDate.getTime() < today.getTime()) {
    throw AppError.conflict(
      "This line's start date has passed — move it to today or later before raising an RFQ",
    );
  }

  // The terms and scopes live on the enquiry header; the line keeps only its
  // own requirement fields. The picker reads one merged row of both.
  const source = { ...line, ...line.enquiry } as Record<string, unknown>;

  // Omitted includeFields means "copy everything", which keeps every older
  // caller (and the enquiry-screen shortcuts) behaving exactly as before. The
  // resolved keys are stored on the draft so its field picker opens with the
  // same choice that was used to raise it.
  const includedLineFields = selectedRfqLineFields(source, input.includeFields);

  // The sales user's optional remark is the only free-text note on the RFQ.
  const notes = input.remark?.trim() || null;

  const rfq = await createRfq(
    {
      // Core facts are never optional: without them the vendor cannot quote.
      enquiryLineId: line.id,
      craneType: line.craneTypeCode,
      capacityT: num(line.capacityT),
      quantity: 1,
      // A line without a start date means "to be confirmed"; the template's
      // free-text TBC is represented by the absence of a date.
      startDateTbc: line.requiredStartDate === null,
      siteLocation: line.enquiry.shipToCity,
      siteStateCode: line.enquiry.siteStateCode,
      sitePincode: null,
      requiredStartDate: line.requiredStartDate ?? new Date(),
      durationValue: num(line.durationValue) ?? 1,
      durationUnit: line.durationUnit ?? DurationUnit.DAYS,

      // The shared mapping owns the line-name → RFQ-column differences. Keys
      // not chosen here are absent, so createRfq stores their columns as null.
      includedLineFields,
      ...createLineFieldPatch(source, includedLineFields),
      notes: notes ?? undefined,
    },
    actor,
  );

  // A line with an RFQ is no longer merely shortlisted; the dispatch trigger
  // moves it to RFQ Sent. Reaching the create step moves it to Shortlisted.
  await trail.onVendorShortlisted(lineId, actor);

  return rfq;
}

// --- one line --------------------------------------------------------------

/**
 * One line item on its own. The line editor needs it to prefill the form;
 * nothing else about the line's sourcing history is returned here.
 */
export async function getLine(lineId: string, actor: Actor) {
  assertInternal(actor);
  const line = await prisma.enquiryLineItem.findUnique({
    where: { id: lineId },
    select: LINE_SELECT,
  });
  if (!line) throw AppError.notFound("That enquiry item does not exist");
  return { line: toLineView(line as unknown as LineRow) };
}

export type { CreateEnquiryInput };

// --- recommendations (P2) -------------------------------------------------

/** The latest recommendations plus the snapshot history. */
export async function getLineRecommendations(
  lineId: string,
  actor: Actor,
  rawQuery?: unknown,
) {
  assertInternal(actor);
  const query = recommendationQuerySchema.parse(rawQuery ?? {});
  const recommendations = await getRecommendation(lineId, actor, query.mode);
  const snapshots = await listSnapshots(lineId);
  return { recommendations, snapshots, routeAvailable: env.route.polyline };
}

/** Re-run the engine and keep the earlier snapshots. */
export async function refreshLineRecommendations(lineId: string, actor: Actor) {
  assertInternal(actor);
  const recommendations = await evaluateAndStore(lineId, actor, "refresh");
  const snapshots = await listSnapshots(lineId);
  return { recommendations, snapshots, routeAvailable: env.route.polyline };
}

/** The drivable path from the job site to one crane (route.service). */
export async function getLineRoute(
  lineId: string,
  rawQuery: unknown,
  actor: Actor,
) {
  assertInternal(actor);
  const query = lineRouteQuerySchema.parse(rawQuery ?? {});
  return resolveLineRoute(lineId, query.craneId, actor);
}

// --- comparison (P3) ------------------------------------------------------

/** The line's comparable quotations, ranked (BPD 6.15). */
export function getLineComparison(lineId: string, actor: Actor) {
  return compareQuotationsForLine(lineId, actor);
}
