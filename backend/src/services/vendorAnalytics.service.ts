import { Prisma } from "../generated/prisma/client";
import { prisma } from "../lib/database";
import { AppError } from "../middleware/errorHandler";
import type { AuthedRequest } from "../middleware/auth";
import { getSettings } from "../utils/settings";

/**
 * Vendor analytics.
 *
 * Three read-only answers for the signed-in vendor: what was won, where it was
 * won or lost, and what is waiting on them now. The vendor id always comes from
 * the authenticated user; there is no vendor id in any query or body, so a
 * crafted request cannot widen the scope to another company.
 *
 * Counts, sums and pagination all run in PostgreSQL. The service only shapes the
 * rows the database returns.
 */

export type VendorOutcome = "WON" | "LOST" | "OPEN" | "MISSED";
export type VendorAnalyticsGranularity = "week" | "month";
export type VendorHistorySort =
  | "invitedAt"
  | "rfqNumber"
  | "quotedValue"
  | "awardedValue"
  | "tatHours"
  | "outcome";

export interface VendorAnalyticsInput {
  from: Date;
  /** Inclusive end of the period. */
  to: Date;
  outcome?: VendorOutcome;
  granularity: VendorAnalyticsGranularity;
  actor: Pick<AuthedRequest["user"], "id" | "role" | "vendorId">;
}

export interface VendorHistoryInput extends VendorAnalyticsInput {
  search?: string;
  sort: VendorHistorySort;
  direction: "asc" | "desc";
  page: number;
  pageSize: number;
}

interface VendorFilters extends VendorAnalyticsInput {
  vendorId: string;
}

export interface VendorMetricValue {
  value: number | null;
  previous: number | null;
  delta: number | null;
  deltaPct: number | null;
}

export interface VendorFilterEcho {
  from: string;
  to: string;
  outcome: VendorOutcome | null;
  granularity: VendorAnalyticsGranularity;
}

export interface VendorAnalyticsSummary {
  filters: VendorFilterEcho;
  vendor: { name: string };
  kpis: {
    awardedValue: VendorMetricValue;
    winRate: VendorMetricValue;
    avgResponseHours: VendorMetricValue;
    pendingAction: VendorMetricValue;
  };
  counts: {
    invited: number;
    quoted: number;
    awarded: number;
    lost: number;
    open: number;
    missed: number;
    countered: number;
  };
  monthly: Array<{ bucket: string; count: number; value: number }>;
  outcomes: Array<{ key: VendorOutcome; label: string; count: number }>;
  categories: Array<{
    code: string;
    name: string;
    invited: number;
    quoted: number;
    awarded: number;
    winRate: number | null;
    awardedValue: number;
  }>;
  negotiation: {
    quotedThreads: number;
    counteredThreads: number;
    counterRate: number | null;
    acceptedCounters: number;
    counterAcceptanceRate: number | null;
    avgReductionPct: number | null;
    reductionValue: number;
  };
}

export interface VendorAttentionItem {
  threadId: string;
  rfqId: string;
  rfqNumber: string;
  craneTypeName: string;
  siteLocation: string;
  kind: "QUOTE" | "COUNTER";
  dueAt: string;
  hoursLeft: number;
  roundsUsed: number;
  roundsMax: number;
}

export interface VendorAnalyticsAttention {
  filters: VendorFilterEcho;
  counts: { awaitingQuote: number; awaitingCounter: number; total: number };
  items: VendorAttentionItem[];
}

export interface VendorHistoryRow {
  rfqId: string;
  rfqNumber: string;
  craneType: string;
  craneTypeName: string;
  siteLocation: string;
  invitedAt: string;
  quotedAt: string | null;
  quotedValue: number | null;
  awardedAt: string | null;
  awardedValue: number | null;
  outcome: VendorOutcome;
  status: string;
  tatHours: number | null;
}

export interface VendorAnalyticsHistory {
  filters: VendorFilterEcho;
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  rows: VendorHistoryRow[];
}

const CLOSED_AFTER_DAYS = 30;
const MAX_COUNTER_ROUNDS = 5;

const OUTCOME_LABELS: Record<VendorOutcome, string> = {
  WON: "Won",
  LOST: "Lost",
  OPEN: "Open",
  MISSED: "No response",
};

// ---------------------------------------------------------------------------
// scoping and shared SQL
// ---------------------------------------------------------------------------

function resolveFilters(input: VendorAnalyticsInput): VendorFilters {
  if (input.actor.role !== "vendor_user") {
    throw AppError.forbidden("Vendor analytics are available to vendor accounts only");
  }
  if (!input.actor.vendorId) {
    throw AppError.forbidden("Your account is not linked to a vendor");
  }
  return { ...input, vendorId: input.actor.vendorId };
}

function isoDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function filterEcho(filters: VendorFilters): VendorFilterEcho {
  return {
    from: isoDay(filters.from),
    to: isoDay(filters.to),
    outcome: filters.outcome ?? null,
    granularity: filters.granularity,
  };
}

function previousPeriod(filters: VendorFilters): { from: Date; to: Date } {
  const length = filters.to.getTime() - filters.from.getTime() + 1;
  const to = new Date(filters.from.getTime() - 1);
  const from = new Date(to.getTime() - length + 1);
  return { from, to };
}

function percent(numerator: number, denominator: number): number | null {
  if (denominator <= 0) return null;
  return Math.round((numerator / denominator) * 1000) / 10;
}

function round(value: number | null, digits = 1): number | null {
  if (value === null || !Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function metricValue(current: number | null, previous: number | null): VendorMetricValue {
  const delta =
    current === null || previous === null ? null : Math.round((current - previous) * 10) / 10;
  const deltaPct =
    current === null || previous === null || previous === 0
      ? null
      : Math.round(((current - previous) / Math.abs(previous)) * 1000) / 10;
  return { value: current, previous, delta, deltaPct };
}

function numeric(value: unknown): number {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function numericOrNull(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function cohortSql(filters: VendorFilters): Prisma.Sql {
  return Prisma.sql`
    cohort AS (
      SELECT
        r.id,
        r."rfqNumber",
        r.status,
        r."sentAt",
        r."createdAt",
        r."craneType",
        r."siteLocation",
        rv."createdAt" AS "invitedAt",
        COALESCE(ct.name, r."craneType") AS "craneTypeName",
        EXISTS (
          SELECT 1 FROM quotations q
          WHERE q."rfqId" = r.id
            AND q."vendorId" = ${filters.vendorId}
            AND q."offeredBy" = 'VENDOR'
        ) AS "hasQuote",
        EXISTS (
          SELECT 1 FROM quotations q
          WHERE q."rfqId" = r.id
            AND q."vendorId" = ${filters.vendorId}
            AND q."offeredBy" = 'SML'
        ) AS "hasCounter",
        EXISTS (
          SELECT 1 FROM quotations q
          WHERE q."rfqId" = r.id
            AND q."vendorId" = ${filters.vendorId}
            AND q.status = 'AWARDED'
        ) AS "won",
        EXISTS (
          SELECT 1 FROM quotations q
          WHERE q."rfqId" = r.id AND q.status = 'AWARDED'
        ) AS "awardedSomeone",
        EXISTS (
          SELECT 1 FROM quote_threads t
          WHERE t."rfqId" = r.id
            AND t."vendorId" = ${filters.vendorId}
            AND t.status IN ('WAITING_FOR_VENDOR', 'WAITING_FOR_SML', 'VENDOR_ACCEPTED')
        ) AS "hasLiveThread",
        EXISTS (
          SELECT 1 FROM quote_threads t
          WHERE t."rfqId" = r.id
            AND t."vendorId" = ${filters.vendorId}
            AND t."closedReason" = 'REJECTED_BY_SML'
        ) AS "rejectedMe",
        (
          SELECT MIN(q."submittedAt")
          FROM quotations q
          WHERE q."rfqId" = r.id
            AND q."vendorId" = ${filters.vendorId}
            AND q."offeredBy" = 'VENDOR'
        ) AS "firstQuoteAt"
      FROM rfqs r
      JOIN rfq_vendor_recipients rv ON rv."rfqId" = r.id
      LEFT JOIN crane_types ct ON ct.code = r."craneType"
      WHERE rv."vendorId" = ${filters.vendorId}
        AND rv."createdAt" >= ${filters.from}
        AND rv."createdAt" <= ${filters.to}
    )
  `;
}

function scopedCtes(filters: VendorFilters): Prisma.Sql {
  const outcomeWhere = filters.outcome
    ? Prisma.sql`WHERE outcome = ${filters.outcome}`
    : Prisma.empty;
  return Prisma.sql`
    WITH ${cohortSql(filters)},
    classified AS (
      SELECT
        c.*,
        CASE
          WHEN c."won" THEN 'WON'
          WHEN NOT c."hasQuote" THEN
            CASE
              WHEN c.status = 'OPEN'
                AND (
                  COALESCE(c."sentAt", c."invitedAt") IS NULL
                  OR COALESCE(c."sentAt", c."invitedAt")
                    >= CURRENT_TIMESTAMP - make_interval(days => ${CLOSED_AFTER_DAYS})
                )
              THEN 'OPEN'
              ELSE 'MISSED'
            END
          WHEN c.status = 'CANCELLED' THEN 'LOST'
          WHEN c."awardedSomeone" THEN 'LOST'
          WHEN c.status = 'OPEN'
            AND (
              COALESCE(c."sentAt", c."invitedAt") IS NULL
              OR COALESCE(c."sentAt", c."invitedAt")
                >= CURRENT_TIMESTAMP - make_interval(days => ${CLOSED_AFTER_DAYS})
            )
          THEN 'OPEN'
          ELSE 'LOST'
        END AS outcome
      FROM cohort c
    ),
    scoped AS (
      SELECT * FROM classified ${outcomeWhere}
    )
  `;
}

function latestQuoteSql(filters: VendorFilters): Prisma.Sql {
  return Prisma.sql`
    latest_quote AS (
      SELECT DISTINCT ON (q."rfqId")
        q."rfqId",
        q."totalQuotedValue"::double precision AS "value",
        q."submittedAt"
      FROM quotations q
      JOIN scoped s ON s.id = q."rfqId"
      WHERE q."vendorId" = ${filters.vendorId}
        AND q."offeredBy" = 'VENDOR'
      ORDER BY q."rfqId", q."submittedAt" DESC, q."version" DESC
    )
  `;
}

function awardSql(filters: VendorFilters): Prisma.Sql {
  return Prisma.sql`
    award AS (
      SELECT
        q."rfqId",
        MIN(COALESCE(q."statusChangedAt", q."updatedAt")) AS "awardedAt",
        COALESCE(SUM(q."totalQuotedValue"::double precision), 0) AS "awardedValue",
        COUNT(*)::int AS "awardedCount"
      FROM quotations q
      JOIN scoped s ON s.id = q."rfqId"
      WHERE q."vendorId" = ${filters.vendorId}
        AND q.status = 'AWARDED'
      GROUP BY q."rfqId"
    )
  `;
}

// ---------------------------------------------------------------------------
// aggregates
// ---------------------------------------------------------------------------

interface CoreRow {
  invited: number;
  quoted: number;
  awarded: number;
  lost: number;
  open: number;
  missed: number;
  countered: number;
}

async function coreCounts(filters: VendorFilters): Promise<CoreRow> {
  const rows = await prisma.$queryRaw<CoreRow[]>(Prisma.sql`
    ${scopedCtes(filters)}
    SELECT
      COUNT(*)::int AS invited,
      COUNT(*) FILTER (WHERE "hasQuote")::int AS quoted,
      COUNT(*) FILTER (WHERE outcome = 'WON')::int AS awarded,
      COUNT(*) FILTER (WHERE outcome = 'LOST')::int AS lost,
      COUNT(*) FILTER (WHERE outcome = 'OPEN')::int AS open,
      COUNT(*) FILTER (WHERE outcome = 'MISSED')::int AS missed,
      COUNT(*) FILTER (WHERE "hasCounter")::int AS countered
    FROM scoped
  `);
  return (
    rows[0] ?? {
      invited: 0,
      quoted: 0,
      awarded: 0,
      lost: 0,
      open: 0,
      missed: 0,
      countered: 0,
    }
  );
}

interface RevenueRow {
  value: number;
  count: number;
}

async function revenue(filters: VendorFilters): Promise<RevenueRow> {
  const rows = await prisma.$queryRaw<RevenueRow[]>(Prisma.sql`
    ${scopedCtes(filters)},
    ${awardSql(filters)}
    SELECT
      COALESCE(SUM(a."awardedValue"), 0)::double precision AS value,
      COUNT(*)::int AS count
    FROM award a
  `);
  return rows[0] ?? { value: 0, count: 0 };
}

interface ResponseRow {
  count: number;
  avg_hours: number | null;
}

async function responseStats(filters: VendorFilters): Promise<ResponseRow> {
  const rows = await prisma.$queryRaw<ResponseRow[]>(Prisma.sql`
    ${scopedCtes(filters)}
    SELECT
      COUNT(*)::int AS count,
      AVG(
        GREATEST(
          EXTRACT(EPOCH FROM (s."firstQuoteAt" - COALESCE(s."sentAt", s."invitedAt")))
            / 3600.0,
          0
        )
      ) AS avg_hours
    FROM scoped s
    WHERE s."firstQuoteAt" IS NOT NULL
      AND COALESCE(s."sentAt", s."invitedAt") IS NOT NULL
  `);
  return rows[0] ?? { count: 0, avg_hours: null };
}

async function monthly(
  filters: VendorFilters,
): Promise<Array<{ bucket: string; count: number; value: number }>> {
  const gran = Prisma.raw(`'${filters.granularity}'`);
  const step =
    filters.granularity === "week" ? Prisma.raw("'1 week'") : Prisma.raw("'1 month'");
  const rows = await prisma.$queryRaw<
    Array<{ bucket: Date; count: number; value: number }>
  >(Prisma.sql`
    ${scopedCtes(filters)},
    ${awardSql(filters)},
    buckets AS (
      SELECT generate_series(
        date_trunc(${gran}, CAST(${filters.from} AS timestamp)),
        date_trunc(${gran}, CAST(${filters.to} AS timestamp)),
        ${step}
      ) AS bucket
    )
    SELECT
      b.bucket,
      COUNT(a.*)::int AS count,
      COALESCE(SUM(a."awardedValue"), 0)::double precision AS value
    FROM buckets b
    LEFT JOIN award a ON date_trunc(${gran}, a."awardedAt") = b.bucket
    GROUP BY b.bucket
    ORDER BY b.bucket
  `);
  return rows.map((row) => ({
    bucket: row.bucket.toISOString(),
    count: numeric(row.count),
    value: numeric(row.value),
  }));
}

async function outcomeRows(
  filters: VendorFilters,
): Promise<Array<{ outcome: VendorOutcome; count: number }>> {
  const rows = await prisma.$queryRaw<
    Array<{ outcome: VendorOutcome; count: number }>
  >(Prisma.sql`
    ${scopedCtes(filters)}
    SELECT outcome, COUNT(*)::int AS count
    FROM scoped
    GROUP BY outcome
  `);
  return rows.map((row) => ({ outcome: row.outcome, count: numeric(row.count) }));
}

async function categories(
  filters: VendorFilters,
): Promise<VendorAnalyticsSummary["categories"]> {
  const rows = await prisma.$queryRaw<
    Array<{
      code: string;
      name: string;
      invited: number;
      quoted: number;
      awarded: number;
      awardedValue: number;
    }>
  >(Prisma.sql`
    ${scopedCtes(filters)},
    ${awardSql(filters)}
    SELECT
      s."craneType" AS code,
      s."craneTypeName" AS name,
      COUNT(*)::int AS invited,
      COUNT(*) FILTER (WHERE s."hasQuote")::int AS quoted,
      COUNT(*) FILTER (WHERE s.outcome = 'WON')::int AS awarded,
      COALESCE(SUM(a."awardedValue"), 0)::double precision AS "awardedValue"
    FROM scoped s
    LEFT JOIN award a ON a."rfqId" = s.id
    GROUP BY s."craneType", s."craneTypeName"
    HAVING COUNT(*) FILTER (WHERE s."hasQuote") > 0
    ORDER BY
      (
        COUNT(*) FILTER (WHERE s.outcome = 'WON')::float
        / NULLIF(COUNT(*) FILTER (WHERE s."hasQuote"), 0)
      ) DESC NULLS LAST,
      invited DESC,
      name ASC
  `);
  return rows.map((row) => ({
    code: row.code,
    name: row.name,
    invited: numeric(row.invited),
    quoted: numeric(row.quoted),
    awarded: numeric(row.awarded),
    winRate: percent(numeric(row.awarded), numeric(row.quoted)),
    awardedValue: round(numeric(row.awardedValue), 2) ?? 0,
  }));
}

async function negotiation(
  filters: VendorFilters,
): Promise<VendorAnalyticsSummary["negotiation"]> {
  const rows = await prisma.$queryRaw<
    Array<{
      quoted_threads: number;
      countered_threads: number;
      accepted_counters: number;
      avg_reduction_pct: number | null;
      reduction_value: number | null;
    }>
  >(Prisma.sql`
    ${scopedCtes(filters)},
    my_threads AS (
      SELECT
        t.id,
        t.status,
        COUNT(*) FILTER (WHERE q."offeredBy" = 'VENDOR')::int AS vendor_offers,
        COUNT(*) FILTER (WHERE q."offeredBy" = 'SML')::int AS sml_offers,
        (
          ARRAY_AGG(q."totalQuotedValue"::double precision ORDER BY q."submittedAt" ASC, q."version" ASC)
            FILTER (WHERE q."offeredBy" = 'VENDOR')
        )[1] AS first_vendor_value,
        (
          ARRAY_AGG(q."totalQuotedValue"::double precision ORDER BY q."submittedAt" DESC, q."version" DESC)
            FILTER (WHERE q."offeredBy" = 'VENDOR')
        )[1] AS final_vendor_value,
        (
          ARRAY_AGG(q."totalQuotedValue"::double precision ORDER BY q."submittedAt" DESC, q."version" DESC)
            FILTER (WHERE q."offeredBy" = 'SML')
        )[1] AS latest_sml_value,
        (
          ARRAY_AGG(q."totalQuotedValue"::double precision ORDER BY q."version" DESC)
            FILTER (WHERE q.status = 'AWARDED')
        )[1] AS awarded_value
      FROM quote_threads t
      JOIN scoped s ON s.id = t."rfqId"
      JOIN quotations q ON q."threadId" = t.id
      WHERE t."vendorId" = ${filters.vendorId}
      GROUP BY t.id, t.status
    ),
    valued AS (
      SELECT
        *,
        CASE
          WHEN status IN ('VENDOR_ACCEPTED', 'AWARDED')
          THEN COALESCE(awarded_value, latest_sml_value, final_vendor_value)
          ELSE final_vendor_value
        END AS accepted_value
      FROM my_threads
    )
    SELECT
      COUNT(*) FILTER (WHERE vendor_offers > 0)::int AS quoted_threads,
      COUNT(*) FILTER (
        WHERE vendor_offers > 0 AND sml_offers > 0
      )::int AS countered_threads,
      COUNT(*) FILTER (
        WHERE vendor_offers > 0
          AND sml_offers > 0
          AND status IN ('VENDOR_ACCEPTED', 'AWARDED')
      )::int AS accepted_counters,
      AVG(
        CASE
          WHEN sml_offers > 0
            AND first_vendor_value > 0
            AND accepted_value IS NOT NULL
          THEN GREATEST(first_vendor_value - accepted_value, 0)
            / first_vendor_value * 100
        END
      ) AS avg_reduction_pct,
      COALESCE(SUM(
        CASE
          WHEN sml_offers > 0
            AND first_vendor_value > 0
            AND accepted_value IS NOT NULL
          THEN GREATEST(first_vendor_value - accepted_value, 0)
          ELSE 0
        END
      ), 0)::double precision AS reduction_value
    FROM valued
  `);
  const row = rows[0] ?? {
    quoted_threads: 0,
    countered_threads: 0,
    accepted_counters: 0,
    avg_reduction_pct: null,
    reduction_value: null,
  };
  const quotedThreads = numeric(row.quoted_threads);
  const counteredThreads = numeric(row.countered_threads);
  return {
    quotedThreads,
    counteredThreads,
    counterRate: percent(counteredThreads, quotedThreads),
    acceptedCounters: numeric(row.accepted_counters),
    counterAcceptanceRate: percent(numeric(row.accepted_counters), counteredThreads),
    avgReductionPct: round(numericOrNull(row.avg_reduction_pct)),
    reductionValue: round(numeric(row.reduction_value), 2) ?? 0,
  };
}

interface PendingRow {
  threadId: string;
  rfqId: string;
  rfqNumber: string;
  craneTypeName: string;
  siteLocation: string;
  kind: "QUOTE" | "COUNTER";
  dueAt: Date;
  hoursLeft: number;
  roundsUsed: number;
}

async function pendingRows(
  filters: VendorFilters,
  slaHours: number,
): Promise<PendingRow[]> {
  const rows = await prisma.$queryRaw<PendingRow[]>(Prisma.sql`
    ${scopedCtes(filters)},
    latest AS (
      SELECT DISTINCT ON (q."threadId")
        q."threadId",
        q."offeredBy",
        q."submittedAt"
      FROM quotations q
      JOIN scoped s ON s.id = q."rfqId"
      WHERE q."vendorId" = ${filters.vendorId}
      ORDER BY q."threadId", q."version" DESC, q."submittedAt" DESC
    ),
    sml_rounds AS (
      SELECT
        q."threadId",
        COUNT(*)::int AS rounds
      FROM quotations q
      JOIN scoped s ON s.id = q."rfqId"
      WHERE q."vendorId" = ${filters.vendorId}
        AND q."offeredBy" = 'SML'
      GROUP BY q."threadId"
    )
    SELECT
      t.id AS "threadId",
      s.id AS "rfqId",
      s."rfqNumber",
      s."craneTypeName",
      s."siteLocation",
      CASE WHEN l."offeredBy" = 'SML' THEN 'COUNTER'::text ELSE 'QUOTE'::text END AS kind,
      CASE
        WHEN l."offeredBy" = 'SML'
          THEN l."submittedAt" + make_interval(hours => ${slaHours})
        ELSE COALESCE(s."sentAt", s."invitedAt") + make_interval(hours => ${slaHours})
      END AS "dueAt",
      EXTRACT(EPOCH FROM (
        CASE
          WHEN l."offeredBy" = 'SML'
            THEN l."submittedAt" + make_interval(hours => ${slaHours})
          ELSE COALESCE(s."sentAt", s."invitedAt") + make_interval(hours => ${slaHours})
        END - CURRENT_TIMESTAMP
      ))::double precision / 3600.0 AS "hoursLeft",
      COALESCE(sr.rounds, 0)::int AS "roundsUsed"
    FROM quote_threads t
    JOIN scoped s ON s.id = t."rfqId"
    LEFT JOIN latest l ON l."threadId" = t.id
    LEFT JOIN sml_rounds sr ON sr."threadId" = t.id
    WHERE t."vendorId" = ${filters.vendorId}
      AND t.status = 'WAITING_FOR_VENDOR'
      AND s.status = 'OPEN'
      AND (l."offeredBy" IS NULL OR l."offeredBy" = 'SML')
      AND (l."offeredBy" IS NULL OR COALESCE(sr.rounds, 0) < ${MAX_COUNTER_ROUNDS})
    ORDER BY "dueAt" ASC
  `);
  return rows.map((row) => ({
    ...row,
    dueAt: row.dueAt,
    hoursLeft: Math.round(numeric(row.hoursLeft) * 10) / 10,
    roundsUsed: numeric(row.roundsUsed),
  }));
}

function attentionItems(rows: PendingRow[]): VendorAttentionItem[] {
  return rows.map((row) => ({
    threadId: row.threadId,
    rfqId: row.rfqId,
    rfqNumber: row.rfqNumber,
    craneTypeName: row.craneTypeName,
    siteLocation: row.siteLocation,
    kind: row.kind,
    dueAt: row.dueAt.toISOString(),
    hoursLeft: row.hoursLeft,
    roundsUsed: row.roundsUsed,
    roundsMax: MAX_COUNTER_ROUNDS,
  }));
}

// ---------------------------------------------------------------------------
// public reads
// ---------------------------------------------------------------------------

export async function vendorAnalyticsSummary(
  input: VendorAnalyticsInput,
): Promise<VendorAnalyticsSummary> {
  const filters = resolveFilters(input);
  const settings = await getSettings();
  const slaHours = settings.alertRfqSlaHours;
  const previousFilters = { ...filters, ...previousPeriod(filters) };

  const [
    vendor,
    counts,
    previousCounts,
    currentRevenue,
    previousRevenue,
    currentResponse,
    previousResponse,
    monthlyRows,
    outcomeCounts,
    categoryRows,
    negotiationRow,
    currentPending,
    previousPending,
  ] = await Promise.all([
    prisma.vendor.findUnique({
      where: { id: filters.vendorId },
      select: { name: true },
    }),
    coreCounts(filters),
    coreCounts(previousFilters),
    revenue(filters),
    revenue(previousFilters),
    responseStats(filters),
    responseStats(previousFilters),
    monthly(filters),
    outcomeRows(filters),
    categories(filters),
    negotiation(filters),
    pendingRows(filters, slaHours),
    pendingRows(previousFilters, slaHours),
  ]);

  const currentWinRate = percent(counts.awarded, counts.quoted);
  const previousWinRate = percent(previousCounts.awarded, previousCounts.quoted);
  const currentAvgHours = round(numericOrNull(currentResponse.avg_hours), 2);
  const previousAvgHours = round(numericOrNull(previousResponse.avg_hours), 2);

  const outcomeMap = new Map(outcomeCounts.map((row) => [row.outcome, row.count]));

  return {
    filters: filterEcho(filters),
    vendor: { name: vendor?.name?.trim() || "Your company" },
    kpis: {
      awardedValue: metricValue(
        round(numeric(currentRevenue.value), 2),
        round(numeric(previousRevenue.value), 2),
      ),
      winRate: metricValue(currentWinRate, previousWinRate),
      avgResponseHours: metricValue(currentAvgHours, previousAvgHours),
      pendingAction: metricValue(currentPending.length, previousPending.length),
    },
    counts: {
      invited: numeric(counts.invited),
      quoted: numeric(counts.quoted),
      awarded: numeric(counts.awarded),
      lost: numeric(counts.lost),
      open: numeric(counts.open),
      missed: numeric(counts.missed),
      countered: numeric(counts.countered),
    },
    monthly: monthlyRows,
    outcomes: (["WON", "LOST", "OPEN", "MISSED"] as const).map((key) => ({
      key,
      label: OUTCOME_LABELS[key],
      count: outcomeMap.get(key) ?? 0,
    })),
    categories: categoryRows,
    negotiation: negotiationRow,
  };
}

export async function vendorAnalyticsAttention(
  input: VendorAnalyticsInput,
): Promise<VendorAnalyticsAttention> {
  const filters = resolveFilters(input);
  const settings = await getSettings();
  const rows = await pendingRows(filters, settings.alertRfqSlaHours);
  const awaitingQuote = rows.filter((row) => row.kind === "QUOTE").length;
  const awaitingCounter = rows.filter((row) => row.kind === "COUNTER").length;

  return {
    filters: filterEcho(filters),
    counts: {
      awaitingQuote,
      awaitingCounter,
      total: rows.length,
    },
    items: attentionItems(rows),
  };
}

function historySearch(filters: VendorFilters, search?: string): Prisma.Sql {
  const needle = search?.trim() ?? "";
  if (!needle) return Prisma.empty;
  const like = `%${needle}%`;
  return Prisma.sql`
    AND (
      s."rfqNumber" ILIKE ${like}
      OR s."craneTypeName" ILIKE ${like}
      OR s."siteLocation" ILIKE ${like}
    )
  `;
}

function historyOrder(input: VendorHistoryInput): Prisma.Sql {
  const direction = input.direction === "asc" ? "ASC" : "DESC";
  const column: Record<VendorHistorySort, string> = {
    invitedAt: '"invitedAt"',
    rfqNumber: '"rfqNumber"',
    quotedValue: '"quotedValue"',
    awardedValue: '"awardedValue"',
    tatHours: '"tatHours"',
    outcome:
      "CASE \"outcome\" WHEN 'WON' THEN 1 WHEN 'OPEN' THEN 2 WHEN 'MISSED' THEN 3 ELSE 4 END",
  };
  return Prisma.raw(`${column[input.sort]} ${direction} NULLS LAST`);
}

export async function vendorAnalyticsHistory(
  input: VendorHistoryInput,
): Promise<VendorAnalyticsHistory> {
  const filters = resolveFilters(input);
  const where = historySearch(filters, input.search);
  const offset = (input.page - 1) * input.pageSize;

  const [countRows, rows] = await Promise.all([
    prisma.$queryRaw<Array<{ total: number }>>(Prisma.sql`
      ${scopedCtes(filters)}
      SELECT COUNT(*)::int AS total
      FROM scoped s
      WHERE TRUE ${where}
    `),
    prisma.$queryRaw<
      Array<{
        rfqId: string;
        rfqNumber: string;
        craneType: string;
        craneTypeName: string;
        siteLocation: string;
        invitedAt: Date;
        quotedAt: Date | null;
        quotedValue: number | null;
        awardedAt: Date | null;
        awardedValue: number | null;
        outcome: VendorOutcome;
        status: string;
        tatHours: number | null;
      }>
    >(Prisma.sql`
      ${scopedCtes(filters)},
      ${latestQuoteSql(filters)},
      ${awardSql(filters)}
      SELECT
        s.id AS "rfqId",
        s."rfqNumber",
        s."craneType",
        s."craneTypeName",
        s."siteLocation",
        s."invitedAt",
        s."firstQuoteAt" AS "quotedAt",
        lq."value" AS "quotedValue",
        a."awardedAt",
        a."awardedValue",
        s.outcome,
        s.status,
        CASE
          WHEN s."firstQuoteAt" IS NOT NULL
          THEN GREATEST(
            EXTRACT(EPOCH FROM (s."firstQuoteAt" - COALESCE(s."sentAt", s."invitedAt")))
              / 3600.0,
            0
          )
          ELSE NULL
        END AS "tatHours"
      FROM scoped s
      LEFT JOIN latest_quote lq ON lq."rfqId" = s.id
      LEFT JOIN award a ON a."rfqId" = s.id
      WHERE TRUE ${where}
      ORDER BY ${historyOrder(input)}
      LIMIT ${input.pageSize}
      OFFSET ${offset}
    `),
  ]);

  const total = numeric(countRows[0]?.total);
  const totalPages = total === 0 ? 0 : Math.ceil(total / input.pageSize);

  return {
    filters: filterEcho(filters),
    page: input.page,
    pageSize: input.pageSize,
    total,
    totalPages,
    rows: rows.map((row) => ({
      rfqId: row.rfqId,
      rfqNumber: row.rfqNumber,
      craneType: row.craneType,
      craneTypeName: row.craneTypeName,
      siteLocation: row.siteLocation,
      invitedAt: row.invitedAt.toISOString(),
      quotedAt: row.quotedAt ? row.quotedAt.toISOString() : null,
      quotedValue: round(numericOrNull(row.quotedValue), 2),
      awardedAt: row.awardedAt ? row.awardedAt.toISOString() : null,
      awardedValue: round(numericOrNull(row.awardedValue), 2),
      outcome: row.outcome,
      status: row.status,
      tatHours: round(numericOrNull(row.tatHours), 2),
    })),
  };
}
