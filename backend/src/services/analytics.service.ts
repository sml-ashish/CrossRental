import { Prisma, RfqStatus } from "../generated/prisma/client";
import { prisma } from "../lib/database";
import { AppError } from "../middleware/errorHandler";
import type { AuthedRequest } from "../middleware/auth";
import { getSettings } from "../utils/settings";

/**
 * Analytics for the RFQ portal.
 *
 * Every figure is computed from the operational rows the rest of the portal
 * writes. The service is deliberately SQL-first: the dashboard table never
 * loads a quotation, thread or RFQ list into Node just to count it.
 *
 * Scoping is applied here, not in the controller or the UI. A sales user is
 * always narrowed to RFQs they created; an admin may narrow to one sales user.
 * The route also refuses non-SML roles, but this service keeps the boundary in
 * case the route is ever wired differently.
 */

export type AnalyticsGranularity = "day" | "week" | "month";

export interface AnalyticsInput {
  from: Date;
  /** Inclusive end of the period (end-of-day). */
  to: Date;
  vendorId?: string;
  salesUserId?: string;
  category?: string;
  status?: RfqStatus;
  granularity: AnalyticsGranularity;
  compare: boolean;
  actor: Pick<AuthedRequest["user"], "id" | "role">;
}

interface ResolvedFilters extends AnalyticsInput {
  salesUserId?: string;
}

export interface AnalyticsFilterEcho {
  from: string;
  to: string;
  vendorId: string | null;
  salesUserId: string | null;
  category: string | null;
  status: RfqStatus | null;
  granularity: AnalyticsGranularity;
  compare: boolean;
}

export interface MetricValue {
  value: number | null;
  previous: number | null;
  delta: number | null;
  deltaPct: number | null;
}

export interface AnalyticsOptions {
  vendors: Array<{ id: string; name: string }>;
  salesUsers: Array<{ id: string; name: string; email: string }>;
  categories: Array<{ code: string; name: string }>;
}

export interface AnalyticsSummary {
  filters: AnalyticsFilterEcho;
  counts: {
    created: number;
    sent: number;
    awarded: number;
    closed: number;
    lost: number;
    cancelled: number;
  };
  kpis: {
    conversionRate: MetricValue;
    lostRate: MetricValue;
    avgTatHours: MetricValue;
    awardedValue: MetricValue;
    savings: MetricValue;
  };
  funnel: Array<{ stage: string; label: string; count: number; rate: number | null }>;
  aging: Array<{ bucket: string; label: string; count: number }>;
  statusSplit: Array<{ status: string; count: number }>;
  options: AnalyticsOptions;
}

export interface AnalyticsConversion {
  filters: AnalyticsFilterEcho;
  overall: {
    sent: number;
    awarded: number;
    lost: number;
    closed: number;
    conversionRate: number | null;
    lostRate: number | null;
  };
  funnel: Array<{ stage: string; label: string; count: number; rate: number | null }>;
  series: Array<{
    bucket: string;
    sent: number;
    awarded: number;
    lost: number;
    closed: number;
    conversionRate: number | null;
    lostRate: number | null;
  }>;
  statusSeries: Array<{
    bucket: string;
    DRAFT: number;
    OPEN: number;
    AWARDED: number;
    CANCELLED: number;
  }>;
  byCategory: Array<{
    code: string;
    name: string;
    sent: number;
    awarded: number;
    conversionRate: number | null;
  }>;
}

export interface VendorAnalyticsRow {
  vendorId: string;
  vendorName: string;
  invitations: number;
  quotedRfqs: number;
  quotedThreads: number;
  awardedRfqs: number;
  awardedQuotes: number;
  awardedValue: number;
  responseRate: number | null;
  conversionRate: number | null;
  winRate: number | null;
  avgQuotedPrice: number | null;
  avgAwardedPrice: number | null;
  avgDiscountPct: number | null;
  avgResponseTatHours: number | null;
  onTimePct: number | null;
  avgPriceRatio: number | null;
  score: number;
  scoreBreakdown: {
    winRate: number;
    responseRate: number;
    speed: number;
    price: number;
    onTime: number;
  };
  rank: number;
  sparkline: number[];
}

export interface AnalyticsVendors {
  filters: AnalyticsFilterEcho;
  vendors: VendorAnalyticsRow[];
  scoreFormula: string;
}

export interface AnalyticsTat {
  filters: AnalyticsFilterEcho;
  slaHours: number;
  overall: { count: number; avgHours: number | null; medianHours: number | null };
  cycle: { count: number; avgHours: number | null; medianHours: number | null };
  byVendor: Array<{
    vendorId: string;
    vendorName: string;
    count: number;
    avgHours: number | null;
    medianHours: number | null;
    onTimePct: number | null;
  }>;
  distribution: Array<{ bucket: string; label: string; count: number }>;
  heatmap: Array<{ day: number; hour: number; count: number; avgHours: number | null }>;
  series: Array<{
    bucket: string;
    count: number;
    avgHours: number | null;
    medianHours: number | null;
  }>;
}

export interface AnalyticsLost {
  filters: AnalyticsFilterEcho;
  overall: { closed: number; lost: number; lostRate: number | null; lostValue: number };
  reasons: Array<{ reason: string; count: number; value: number }>;
  byStatus: Array<{ status: string; count: number }>;
  series: Array<{
    bucket: string;
    lost: number;
    closed: number;
    lostRate: number | null;
  }>;
}

export interface AnalyticsNegotiation {
  filters: AnalyticsFilterEcho;
  overall: {
    quotedThreads: number;
    counteredThreads: number;
    counterRate: number | null;
    acceptedCounters: number;
    counterAcceptanceRate: number | null;
    avgReductionPct: number | null;
    savings: number;
  };
  byVendor: Array<{
    vendorId: string;
    vendorName: string;
    quotedThreads: number;
    counteredThreads: number;
    counterRate: number | null;
    acceptedCounters: number;
    counterAcceptanceRate: number | null;
    avgReductionPct: number | null;
    savings: number;
  }>;
}

export interface AnalyticsSalesUsers {
  filters: AnalyticsFilterEcho;
  users: Array<{
    userId: string;
    name: string;
    email: string;
    rfqsCreated: number;
    rfqsSent: number;
    awarded: number;
    closed: number;
    lost: number;
    conversionRate: number | null;
    lostRate: number | null;
    avgCycleHours: number | null;
  }>;
}

const CLOSED_AFTER_DAYS = 30;

function resolveFilters(input: AnalyticsInput): ResolvedFilters {
  if (input.actor.role !== "admin_user" && input.actor.role !== "sales_user") {
    throw AppError.forbidden("Analytics are available to SML Administrators and Sales users");
  }
  return {
    ...input,
    salesUserId: input.actor.role === "sales_user" ? input.actor.id : input.salesUserId,
  };
}

function isoDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function granSql(filters: ResolvedFilters): Prisma.Sql {
  return Prisma.raw(`'${filters.granularity}'`);
}

function filterEcho(filters: ResolvedFilters): AnalyticsFilterEcho {
  return {
    from: isoDay(filters.from),
    to: isoDay(filters.to),
    vendorId: filters.vendorId ?? null,
    salesUserId: filters.salesUserId ?? null,
    category: filters.category ?? null,
    status: filters.status ?? null,
    granularity: filters.granularity,
    compare: filters.compare,
  };
}

function previousPeriod(filters: ResolvedFilters): { from: Date; to: Date } {
  const length = filters.to.getTime() - filters.from.getTime() + 1;
  const to = new Date(filters.from.getTime() - 1);
  const from = new Date(to.getTime() - length + 1);
  return { from, to };
}

/** Percent with two decimals, null when the denominator is zero. */
function percent(numerator: number, denominator: number): number | null {
  if (denominator <= 0) return null;
  return Math.round((numerator / denominator) * 10000) / 100;
}

function round(value: number | null, digits = 1): number | null {
  if (value === null || !Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function metric(current: number | null, previous: number | null): MetricValue {
  const delta =
    current === null || previous === null ? null : Math.round((current - previous) * 10) / 10;
  const deltaPct =
    current === null || previous === null || previous === 0
      ? null
      : Math.round(((current - previous) / Math.abs(previous)) * 1000) / 10;
  return { value: current, previous, delta, deltaPct };
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

// ---------------------------------------------------------------------------
// SQL building blocks
// ---------------------------------------------------------------------------

function rfqWhere(filters: ResolvedFilters): Prisma.Sql {
  const parts: Prisma.Sql[] = [
    Prisma.sql`r."createdAt" >= ${filters.from}`,
    Prisma.sql`r."createdAt" <= ${filters.to}`,
  ];
  if (filters.salesUserId) {
    parts.push(Prisma.sql`r."createdById" = ${filters.salesUserId}`);
  }
  if (filters.category) {
    parts.push(Prisma.sql`r."craneType" = ${filters.category}`);
  }
  if (filters.status) {
    parts.push(Prisma.sql`r.status = ${filters.status}::"RfqStatus"`);
  }
  if (filters.vendorId) {
    parts.push(
      Prisma.sql`EXISTS (
        SELECT 1 FROM rfq_vendor_recipients rv
        WHERE rv."rfqId" = r.id AND rv."vendorId" = ${filters.vendorId}
      )`,
    );
  }
  return Prisma.join(parts, " AND ");
}

function cohortCte(filters: ResolvedFilters): Prisma.Sql {
  return Prisma.sql`
    WITH cohort AS (
      SELECT
        r.id,
        r."rfqNumber",
        r.status,
        -- The first send. rfqs."sentAt" is overwritten on every re-send (adding
        -- vendors later), so the earliest recipient row is the real start.
        CASE
          WHEN r."sentAt" IS NULL THEN NULL
          ELSE LEAST(
            r."sentAt",
            COALESCE(
              (SELECT MIN(rv."createdAt") FROM rfq_vendor_recipients rv WHERE rv."rfqId" = r.id),
              r."sentAt"
            )
          )
        END AS "sentAt",
        r."createdAt",
        r."craneType",
        r."createdById",
        r."cancelReason",
        r."cancelledAt"
      FROM rfqs r
      WHERE ${rfqWhere(filters)}
    )
  `;
}

/**
 * `enriched` classifies an RFQ as closed once it is awarded, cancelled, or has
 * been sitting open for 30 days. The staleness cut-off is what lets "no vendor
 * response", "quote expired" and "no decision" appear as loss reasons without a
 * separate lost status on Rfq: a live RFQ becomes a lost opportunity only after
 * it has had a fair chance to close.
 */
function enrichedCte(filters: ResolvedFilters): Prisma.Sql {
  return Prisma.sql`
    ${cohortCte(filters)},
    enriched AS (
      SELECT
        c.*,
        CASE
          WHEN c.status IN ('AWARDED', 'CANCELLED') THEN TRUE
          WHEN c.status = 'OPEN'
            AND c."sentAt" IS NOT NULL
            AND c."sentAt" < CURRENT_TIMESTAMP - make_interval(days => ${CLOSED_AFTER_DAYS})
          THEN TRUE
          ELSE FALSE
        END AS is_closed,
        EXISTS (
          SELECT 1 FROM quotations q
          WHERE q."rfqId" = c.id AND q."offeredBy" = 'VENDOR'
        ) AS has_quote,
        EXISTS (
          SELECT 1 FROM quote_threads t
          WHERE t."rfqId" = c.id
            AND t.status IN ('WAITING_FOR_VENDOR', 'WAITING_FOR_SML', 'VENDOR_ACCEPTED')
        ) AS has_live_thread,
        EXISTS (
          SELECT 1 FROM quote_threads t
          WHERE t."rfqId" = c.id
            AND t."closedReason" IN ('REJECTED_BY_SML', 'DECLINED_BY_VENDOR', 'WITHDRAWN_BY_VENDOR')
        ) AS has_rejection
      FROM cohort c
    ),
    closed AS (
      SELECT
        e.*,
        CASE
          WHEN e.status = 'CANCELLED'
            AND COALESCE(BTRIM(e."cancelReason"), '') <> ''
            THEN 'Cancelled: ' || BTRIM(e."cancelReason")
          WHEN e.status = 'CANCELLED' THEN 'Cancelled'
          WHEN NOT e.has_quote THEN 'No vendor response'
          WHEN e.has_rejection AND NOT e.has_live_thread THEN 'Rejected or declined'
          ELSE 'No decision'
        END AS loss_reason
      FROM enriched e
    )
  `;
}

function firstQuoteCte(): Prisma.Sql {
  return Prisma.sql`
    first_quote AS (
      SELECT DISTINCT ON (q."threadId")
        q."threadId",
        q."rfqId",
        q."vendorId",
        q."submittedAt",
        q."totalQuotedValue" AS "firstValue",
        -- When this vendor was invited: response time is measured per vendor,
        -- not from the RFQ's latest re-send.
        COALESCE(rv."createdAt", c."sentAt") AS "invitedAt"
      FROM quotations q
      JOIN cohort c ON c.id = q."rfqId"
      LEFT JOIN rfq_vendor_recipients rv
        ON rv."rfqId" = q."rfqId" AND rv."vendorId" = q."vendorId"
      WHERE q."offeredBy" = 'VENDOR'
      ORDER BY q."threadId", q.version ASC, q."submittedAt" ASC
    )
  `;
}

function awardedQuotesCte(): Prisma.Sql {
  return Prisma.sql`
    awarded_quotes AS (
      SELECT q.*
      FROM quotations q
      JOIN cohort c ON c.id = q."rfqId"
      WHERE q.status = 'AWARDED'
    )
  `;
}

function awardCte(): Prisma.Sql {
  return Prisma.sql`
    award AS (
      SELECT res."rfqId", MIN(res."createdAt") AS "awardedAt"
      FROM reservations res
      JOIN cohort c ON c.id = res."rfqId"
      WHERE res.type = 'BOOKED'
      GROUP BY res."rfqId"
    )
  `;
}

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------

interface SummaryRow {
  created: number;
  sent: number;
  awarded: number;
  closed: number;
  lost: number;
  cancelled: number;
  avg_hours: number | null;
  awarded_value: number | null;
  savings: number | null;
}

async function summaryKpis(filters: ResolvedFilters): Promise<SummaryRow> {
  const rows = await prisma.$queryRaw<SummaryRow[]>(Prisma.sql`
    ${enrichedCte(filters)},
    ${firstQuoteCte()},
    ${awardedQuotesCte()},
    kpi AS (
      SELECT
        COUNT(*)::int AS created,
        COUNT(*) FILTER (
          WHERE e."sentAt" IS NOT NULL AND e.status NOT IN ('DRAFT', 'CANCELLED')
        )::int AS sent,
        COUNT(*) FILTER (WHERE e.status = 'AWARDED')::int AS awarded,
        COUNT(*) FILTER (WHERE e.is_closed)::int AS closed,
        COUNT(*) FILTER (WHERE e.is_closed AND e.status <> 'AWARDED')::int AS lost,
        COUNT(*) FILTER (WHERE e.status = 'CANCELLED')::int AS cancelled
      FROM enriched e
    ),
    tat AS (
      SELECT
        AVG(
          EXTRACT(EPOCH FROM (f."submittedAt" - f."invitedAt"))::double precision / 3600.0
        ) AS avg_hours
      FROM enriched e
      JOIN first_quote f ON f."rfqId" = e.id
      WHERE e."sentAt" IS NOT NULL
        AND f."submittedAt" >= f."invitedAt"
    ),
    money AS (
      SELECT
        COALESCE(SUM(aq."totalQuotedValue"), 0)::double precision AS awarded_value,
        COALESCE(
          SUM(GREATEST(f."firstValue" - aq."totalQuotedValue", 0)),
          0
        )::double precision AS savings
      FROM awarded_quotes aq
      LEFT JOIN first_quote f ON f."threadId" = aq."threadId"
    )
    SELECT k.*, t.avg_hours, m.awarded_value, m.savings
    FROM kpi k
    CROSS JOIN tat t
    CROSS JOIN money m
  `);

  return (
    rows[0] ?? {
      created: 0,
      sent: 0,
      awarded: 0,
      closed: 0,
      lost: 0,
      cancelled: 0,
      avg_hours: null,
      awarded_value: 0,
      savings: 0,
    }
  );
}

interface FunnelRow {
  created: number;
  sent: number;
  quoted: number;
  negotiated: number;
  awarded: number;
}

async function funnelCounts(filters: ResolvedFilters): Promise<FunnelRow> {
  const rows = await prisma.$queryRaw<FunnelRow[]>(Prisma.sql`
    ${cohortCte(filters)}
    SELECT
      COUNT(*)::int AS created,
      COUNT(*) FILTER (WHERE r."sentAt" IS NOT NULL)::int AS sent,
      COUNT(*) FILTER (
        WHERE EXISTS (
          SELECT 1 FROM quotations q
          WHERE q."rfqId" = r.id AND q."offeredBy" = 'VENDOR'
        )
      )::int AS quoted,
      COUNT(*) FILTER (
        WHERE EXISTS (
          SELECT 1 FROM quotations q
          WHERE q."rfqId" = r.id AND q."offeredBy" = 'SML'
        )
      )::int AS negotiated,
      COUNT(*) FILTER (WHERE r.status = 'AWARDED')::int AS awarded
    FROM cohort r
  `);
  return rows[0] ?? { created: 0, sent: 0, quoted: 0, negotiated: 0, awarded: 0 };
}

function funnelOf(row: FunnelRow): AnalyticsSummary["funnel"] {
  const stages: Array<{ stage: string; label: string; count: number }> = [
    { stage: "created", label: "Created", count: row.created },
    { stage: "sent", label: "Sent", count: row.sent },
    { stage: "quoted", label: "Quoted", count: row.quoted },
    { stage: "negotiated", label: "Negotiated", count: row.negotiated },
    { stage: "awarded", label: "Awarded", count: row.awarded },
  ];
  const first = stages[0]?.count ?? 0;
  return stages.map((stage) => ({
    ...stage,
    rate: first > 0 ? percent(stage.count, first) : null,
  }));
}

async function agingBuckets(filters: ResolvedFilters): Promise<AnalyticsSummary["aging"]> {
  const rows = await prisma.$queryRaw<Array<{ bucket: string; count: number }>>(Prisma.sql`
    ${cohortCte(filters)}
    SELECT
      CASE
        WHEN x.age < INTERVAL '1 day' THEN '0-1d'
        WHEN x.age < INTERVAL '3 days' THEN '1-3d'
        WHEN x.age < INTERVAL '7 days' THEN '3-7d'
        ELSE '7d+'
      END AS bucket,
      COUNT(*)::int AS count
    FROM (
      SELECT CURRENT_TIMESTAMP - r."sentAt" AS age
      FROM cohort r
      WHERE r.status = 'OPEN' AND r."sentAt" IS NOT NULL
    ) x
    GROUP BY bucket
  `);

  const counts = new Map(rows.map((row) => [row.bucket, Number(row.count)]));
  return [
    { bucket: "0-1d", label: "0–1 day", count: counts.get("0-1d") ?? 0 },
    { bucket: "1-3d", label: "1–3 days", count: counts.get("1-3d") ?? 0 },
    { bucket: "3-7d", label: "3–7 days", count: counts.get("3-7d") ?? 0 },
    { bucket: "7d+", label: "7+ days", count: counts.get("7d+") ?? 0 },
  ];
}

async function statusSplit(filters: ResolvedFilters): Promise<AnalyticsSummary["statusSplit"]> {
  const rows = await prisma.$queryRaw<Array<{ status: string; count: number }>>(Prisma.sql`
    ${cohortCte(filters)}
    SELECT r.status::text AS status, COUNT(*)::int AS count
    FROM cohort r
    GROUP BY r.status
  `);
  const counts = new Map(rows.map((row) => [row.status, Number(row.count)]));
  return ["DRAFT", "OPEN", "AWARDED", "CANCELLED"].map((status) => ({
    status,
    count: counts.get(status) ?? 0,
  }));
}

async function filterOptions(filters: ResolvedFilters, actorRole: string): Promise<AnalyticsOptions> {
  const broad: ResolvedFilters = {
    ...filters,
    vendorId: undefined,
    category: undefined,
    status: undefined,
  };

  const [vendors, categories, salesUsers] = await Promise.all([
    prisma.$queryRaw<Array<{ id: string; name: string | null }>>(Prisma.sql`
      ${cohortCte(broad)}
      SELECT DISTINCT v.id, v.name
      FROM cohort c
      JOIN rfq_vendor_recipients rv ON rv."rfqId" = c.id
      JOIN vendors v ON v.id = rv."vendorId"
      ORDER BY v.name ASC NULLS LAST
    `),
    prisma.$queryRaw<Array<{ code: string; name: string | null }>>(Prisma.sql`
      ${cohortCte(broad)}
      SELECT DISTINCT ct.code, ct.name
      FROM cohort c
      JOIN crane_types ct ON ct.code = c."craneType"
      ORDER BY ct.name ASC
    `),
    actorRole === "admin_user"
      ? prisma.user.findMany({
          where: { role: "sales_user", isActive: true },
          select: { id: true, fullName: true, email: true },
          orderBy: [{ fullName: "asc" }, { email: "asc" }],
          take: 1000,
        })
      : Promise.resolve([]),
  ]);

  return {
    vendors: vendors.map((vendor) => ({
      id: vendor.id,
      name: vendor.name?.trim() || "Unnamed vendor",
    })),
    salesUsers: salesUsers.map((user) => ({
      id: user.id,
      name: user.fullName?.trim() || user.email,
      email: user.email,
    })),
    categories: categories.map((category) => ({
      code: category.code,
      name: category.name?.trim() || category.code,
    })),
  };
}

export async function analyticsSummary(input: AnalyticsInput): Promise<AnalyticsSummary> {
  const filters = resolveFilters(input);
  const previous = filters.compare ? previousPeriod(filters) : null;
  const previousFilters = previous ? { ...filters, ...previous } : null;

  const [current, previousRow, funnelRow, aging, statuses, options] = await Promise.all([
    summaryKpis(filters),
    previousFilters ? summaryKpis(previousFilters) : Promise.resolve(null),
    funnelCounts(filters),
    agingBuckets(filters),
    statusSplit(filters),
    filterOptions(filters, filters.actor.role),
  ]);

  // Conversion is awarded over every RFQ created in the period, cancelled ones included.
  const conversionRate = percent(current.awarded, current.created);
  const lostRate = percent(current.lost, current.closed);
  const previousConversion = previousRow ? percent(previousRow.awarded, previousRow.created) : null;
  const previousLost = previousRow ? percent(previousRow.lost, previousRow.closed) : null;

  return {
    filters: filterEcho(filters),
    counts: {
      created: Number(current.created),
      sent: Number(current.sent),
      awarded: Number(current.awarded),
      closed: Number(current.closed),
      lost: Number(current.lost),
      cancelled: Number(current.cancelled),
    },
    kpis: {
      conversionRate: metric(conversionRate, previousConversion),
      lostRate: metric(lostRate, previousLost),
      avgTatHours: metric(round(current.avg_hours), round(previousRow?.avg_hours ?? null)),
      awardedValue: metric(
        round(current.awarded_value, 2),
        round(previousRow?.awarded_value ?? null, 2),
      ),
      savings: metric(round(current.savings, 2), round(previousRow?.savings ?? null, 2)),
    },
    funnel: funnelOf(funnelRow),
    aging,
    statusSplit: statuses,
    options,
  };
}

// ---------------------------------------------------------------------------
// Conversion
// ---------------------------------------------------------------------------

interface ConversionSeriesRow {
  bucket: Date;
  created: number;
  sent: number;
  awarded: number;
  lost: number;
  closed: number;
}

export async function analyticsConversion(input: AnalyticsInput): Promise<AnalyticsConversion> {
  const filters = resolveFilters(input);
  const gran = granSql(filters);

  const [funnelRow, kpiRow, seriesRows, statusRows, categoryRows] = await Promise.all([
    funnelCounts(filters),
    summaryKpis(filters),
    prisma.$queryRaw<ConversionSeriesRow[]>(Prisma.sql`
      ${enrichedCte(filters)}
      SELECT
        date_trunc(${gran}, e."createdAt") AS bucket,
        COUNT(*)::int AS created,
        COUNT(*) FILTER (
          WHERE e."sentAt" IS NOT NULL AND e.status NOT IN ('DRAFT', 'CANCELLED')
        )::int AS sent,
        COUNT(*) FILTER (WHERE e.status = 'AWARDED')::int AS awarded,
        COUNT(*) FILTER (WHERE e.is_closed AND e.status <> 'AWARDED')::int AS lost,
        COUNT(*) FILTER (WHERE e.is_closed)::int AS closed
      FROM enriched e
      GROUP BY bucket
      ORDER BY bucket
    `),
    prisma.$queryRaw<Array<{ bucket: Date; status: string; count: number }>>(Prisma.sql`
      ${cohortCte(filters)}
      SELECT
        date_trunc(${gran}, r."createdAt") AS bucket,
        r.status::text AS status,
        COUNT(*)::int AS count
      FROM cohort r
      GROUP BY bucket, r.status
      ORDER BY bucket
    `),
    prisma.$queryRaw<Array<{ code: string; name: string | null; created: number; sent: number; awarded: number }>>(
      Prisma.sql`
        ${enrichedCte(filters)}
        SELECT
          e."craneType" AS code,
          ct.name,
          COUNT(*)::int AS created,
          COUNT(*) FILTER (
            WHERE e."sentAt" IS NOT NULL AND e.status NOT IN ('DRAFT', 'CANCELLED')
          )::int AS sent,
          COUNT(*) FILTER (WHERE e.status = 'AWARDED')::int AS awarded
        FROM enriched e
        LEFT JOIN crane_types ct ON ct.code = e."craneType"
        GROUP BY e."craneType", ct.name
        ORDER BY sent DESC, ct.name ASC
      `,
    ),
  ]);

  const statusMap = new Map<
    string,
    { bucket: string; DRAFT: number; OPEN: number; AWARDED: number; CANCELLED: number }
  >();
  for (const row of statusRows) {
    const key = row.bucket.toISOString();
    const entry =
      statusMap.get(key) ??
      { bucket: key, DRAFT: 0, OPEN: 0, AWARDED: 0, CANCELLED: 0 };
    if (row.status in entry) {
      entry[row.status as "DRAFT" | "OPEN" | "AWARDED" | "CANCELLED"] = Number(row.count);
    }
    statusMap.set(key, entry);
  }

  const series = seriesRows.map((row) => {
    const sent = Number(row.sent);
    const awarded = Number(row.awarded);
    const lost = Number(row.lost);
    const closed = Number(row.closed);
    return {
      bucket: row.bucket.toISOString(),
      sent,
      awarded,
      lost,
      closed,
      conversionRate: percent(awarded, Number(row.created)),
      lostRate: percent(lost, closed),
    };
  });

  return {
    filters: filterEcho(filters),
    overall: {
      sent: Number(kpiRow.sent),
      awarded: Number(kpiRow.awarded),
      lost: Number(kpiRow.lost),
      closed: Number(kpiRow.closed),
      conversionRate: percent(Number(kpiRow.awarded), Number(kpiRow.created)),
      lostRate: percent(Number(kpiRow.lost), Number(kpiRow.closed)),
    },
    funnel: funnelOf(funnelRow),
    series,
    statusSeries: [...statusMap.values()].sort((a, b) => a.bucket.localeCompare(b.bucket)),
    byCategory: categoryRows.map((row) => ({
      code: row.code,
      name: row.name?.trim() || row.code,
      sent: Number(row.sent),
      awarded: Number(row.awarded),
      conversionRate: percent(Number(row.awarded), Number(row.created)),
    })),
  };
}

// ---------------------------------------------------------------------------
// Vendors
// ---------------------------------------------------------------------------

interface VendorAccumulator {
  vendorId: string;
  vendorName: string;
  invitations: number;
  quotedRfqs: number;
  quotedThreads: number;
  awardedRfqs: number;
  awardedQuotes: number;
  awardedValue: number;
  avgQuotedPrice: number | null;
  avgAwardedPrice: number | null;
  avgDiscountPct: number | null;
  avgResponseTatHours: number | null;
  onTimePct: number | null;
  avgPriceRatio: number | null;
  sparklineMap: Map<string, number>;
}

function monthKeys(filters: ResolvedFilters, count = 6): string[] {
  const end = new Date(Date.UTC(filters.to.getUTCFullYear(), filters.to.getUTCMonth(), 1));
  const keys: string[] = [];
  for (let index = count - 1; index >= 0; index -= 1) {
    const date = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() - index, 1));
    keys.push(date.toISOString().slice(0, 7));
  }
  return keys;
}

export async function analyticsVendors(input: AnalyticsInput): Promise<AnalyticsVendors> {
  const filters = resolveFilters(input);
  const settings = await getSettings();
  const slaHours = settings.alertRfqSlaHours;

  const [invitationRows, quoteRows, awardRows, discountRows, ratioRows, sparkRows] =
    await Promise.all([
      prisma.$queryRaw<Array<{ vendorId: string; vendorName: string | null; invitations: number }>>(
        Prisma.sql`
          ${cohortCte(filters)}
          SELECT
            rv."vendorId" AS "vendorId",
            v.name AS "vendorName",
            COUNT(DISTINCT rv."rfqId")::int AS invitations
          FROM rfq_vendor_recipients rv
          JOIN cohort c ON c.id = rv."rfqId"
          JOIN vendors v ON v.id = rv."vendorId"
          GROUP BY rv."vendorId", v.name
        `,
      ),
      prisma.$queryRaw<
        Array<{
          vendorId: string;
          quotedRfqs: number;
          quotedThreads: number;
          avgQuotedPrice: number | null;
          avgTatHours: number | null;
          onTimePct: number | null;
        }>
      >(Prisma.sql`
        ${cohortCte(filters)},
        ${firstQuoteCte()},
        vendor_rfq AS (
          SELECT f."vendorId", f."rfqId", MIN(f."submittedAt") AS "firstAt", MIN(f."invitedAt") AS "invitedAt"
          FROM first_quote f
          GROUP BY f."vendorId", f."rfqId"
        ),
        tat AS (
          SELECT
            vr."vendorId",
            COUNT(DISTINCT vr."rfqId")::int AS "quotedRfqs",
            AVG(
              EXTRACT(EPOCH FROM (vr."firstAt" - vr."invitedAt"))::double precision / 3600.0
            ) AS "avgTatHours",
            AVG(
              CASE
                WHEN EXTRACT(EPOCH FROM (vr."firstAt" - vr."invitedAt"))::double precision / 3600.0
                  <= ${slaHours}
                THEN 1.0 ELSE 0.0
              END
            ) * 100 AS "onTimePct"
          FROM vendor_rfq vr
          JOIN cohort c ON c.id = vr."rfqId"
          WHERE c."sentAt" IS NOT NULL AND vr."firstAt" >= vr."invitedAt"
          GROUP BY vr."vendorId"
        ),
        threads AS (
          SELECT
            f."vendorId",
            COUNT(*)::int AS "quotedThreads",
            AVG(f."firstValue")::double precision AS "avgQuotedPrice"
          FROM first_quote f
          GROUP BY f."vendorId"
        )
        SELECT
          t."vendorId",
          t."quotedRfqs",
          th."quotedThreads",
          th."avgQuotedPrice",
          t."avgTatHours",
          t."onTimePct"
        FROM tat t
        JOIN threads th ON th."vendorId" = t."vendorId"
      `),
      prisma.$queryRaw<
        Array<{
          vendorId: string;
          awardedQuotes: number;
          awardedRfqs: number;
          awardedValue: number;
          avgAwardedPrice: number | null;
        }>
      >(Prisma.sql`
        ${cohortCte(filters)},
        ${awardedQuotesCte()}
        SELECT
          "vendorId",
          COUNT(*)::int AS "awardedQuotes",
          COUNT(DISTINCT "rfqId")::int AS "awardedRfqs",
          COALESCE(SUM("totalQuotedValue"), 0)::double precision AS "awardedValue",
          AVG("totalQuotedValue")::double precision AS "avgAwardedPrice"
        FROM awarded_quotes
        GROUP BY "vendorId"
      `),
      prisma.$queryRaw<Array<{ vendorId: string; avgDiscountPct: number | null }>>(Prisma.sql`
        ${cohortCte(filters)},
        ${firstQuoteCte()},
        ${awardedQuotesCte()}
        SELECT
          aq."vendorId",
          AVG(
            GREATEST(
              (f."firstValue" - aq."totalQuotedValue") / NULLIF(f."firstValue", 0),
              0
            ) * 100
          ) AS "avgDiscountPct"
        FROM awarded_quotes aq
        JOIN first_quote f ON f."threadId" = aq."threadId"
        GROUP BY aq."vendorId"
      `),
      prisma.$queryRaw<Array<{ vendorId: string; avgPriceRatio: number | null }>>(Prisma.sql`
        ${cohortCte(filters)},
        ${awardedQuotesCte()},
        latest AS (
          SELECT q."rfqId", AVG(q."totalQuotedValue") AS avg_value
          FROM quotations q
          JOIN cohort c ON c.id = q."rfqId"
          WHERE q."isLatest" = TRUE AND q."offeredBy" = 'VENDOR'
          GROUP BY q."rfqId"
        )
        SELECT
          aq."vendorId",
          AVG(aq."totalQuotedValue" / NULLIF(l.avg_value, 0)) AS "avgPriceRatio"
        FROM awarded_quotes aq
        JOIN latest l ON l."rfqId" = aq."rfqId"
        GROUP BY aq."vendorId"
      `),
      prisma.$queryRaw<Array<{ vendorId: string; bucket: Date; value: number }>>(Prisma.sql`
        ${cohortCte(filters)},
        ${awardedQuotesCte()}
        SELECT
          "vendorId",
          date_trunc('month', COALESCE("statusChangedAt", "updatedAt")) AS bucket,
          COALESCE(SUM("totalQuotedValue"), 0)::double precision AS value
        FROM awarded_quotes
        GROUP BY "vendorId", bucket
        ORDER BY bucket
      `),
    ]);

  const map = new Map<string, VendorAccumulator>();
  const ensure = (vendorId: string, vendorName?: string | null): VendorAccumulator => {
    const existing = map.get(vendorId);
    if (existing) {
      if (!existing.vendorName && vendorName) existing.vendorName = vendorName;
      return existing;
    }
    const created: VendorAccumulator = {
      vendorId,
      vendorName: vendorName?.trim() || "Unnamed vendor",
      invitations: 0,
      quotedRfqs: 0,
      quotedThreads: 0,
      awardedRfqs: 0,
      awardedQuotes: 0,
      awardedValue: 0,
      avgQuotedPrice: null,
      avgAwardedPrice: null,
      avgDiscountPct: null,
      avgResponseTatHours: null,
      onTimePct: null,
      avgPriceRatio: null,
      sparklineMap: new Map(),
    };
    map.set(vendorId, created);
    return created;
  };

  for (const row of invitationRows) {
    const entry = ensure(row.vendorId, row.vendorName);
    entry.invitations = Number(row.invitations);
  }
  for (const row of quoteRows) {
    const entry = ensure(row.vendorId);
    entry.quotedRfqs = Number(row.quotedRfqs);
    entry.quotedThreads = Number(row.quotedThreads);
    entry.avgQuotedPrice = row.avgQuotedPrice === null ? null : Number(row.avgQuotedPrice);
    entry.avgResponseTatHours = row.avgTatHours === null ? null : Number(row.avgTatHours);
    entry.onTimePct = row.onTimePct === null ? null : Number(row.onTimePct);
  }
  for (const row of awardRows) {
    const entry = ensure(row.vendorId);
    entry.awardedQuotes = Number(row.awardedQuotes);
    entry.awardedRfqs = Number(row.awardedRfqs);
    entry.awardedValue = Number(row.awardedValue);
    entry.avgAwardedPrice = row.avgAwardedPrice === null ? null : Number(row.avgAwardedPrice);
  }
  for (const row of discountRows) {
    ensure(row.vendorId).avgDiscountPct =
      row.avgDiscountPct === null ? null : Number(row.avgDiscountPct);
  }
  for (const row of ratioRows) {
    ensure(row.vendorId).avgPriceRatio =
      row.avgPriceRatio === null ? null : Number(row.avgPriceRatio);
  }
  for (const row of sparkRows) {
    const entry = ensure(row.vendorId);
    entry.sparklineMap.set(row.bucket.toISOString().slice(0, 7), Number(row.value));
  }

  const keys = monthKeys(filters, 6);
  const vendors = [...map.values()]
    .map((entry) => {
      const responseRate = percent(entry.quotedRfqs, entry.invitations);
      const conversionRate = percent(entry.awardedRfqs, entry.invitations);
      const winRate = percent(entry.awardedQuotes, entry.quotedThreads);
      const onTimePct = entry.onTimePct === null ? null : Math.round(entry.onTimePct * 10) / 10;
      const speed =
        entry.avgResponseTatHours === null || slaHours <= 0
          ? 0
          : clamp01(1 - entry.avgResponseTatHours / slaHours) * 100;
      const price =
        entry.avgPriceRatio === null ? 0 : clamp01(1 - entry.avgPriceRatio) * 100;
      const winComponent = clamp01((winRate ?? 0) / 100) * 100;
      const responseComponent = clamp01((responseRate ?? 0) / 100) * 100;
      const onTimeComponent = clamp01((onTimePct ?? 0) / 100) * 100;

      /*
       * Composite vendor score (0–100), documented here because the number is
       * shown as a rank and must not be a black box:
       *   30% win rate                 awarded quotes / quoted threads
       *   20% response rate            quoted RFQs / invited RFQs
       *   20% response speed           1 − avg response TAT / response SLA
       *   15% price competitiveness    1 − avg awarded price / avg latest quote on the RFQ
       *   15% on-time response         first quote within the response SLA
       * A component with no data scores 0; speed and price are clamped to 0–1.
       */
      const score =
        Math.round(
          (winComponent * 0.3 +
            responseComponent * 0.2 +
            speed * 0.2 +
            price * 0.15 +
            onTimeComponent * 0.15) *
            10,
        ) / 10;

      return {
        vendorId: entry.vendorId,
        vendorName: entry.vendorName,
        invitations: entry.invitations,
        quotedRfqs: entry.quotedRfqs,
        quotedThreads: entry.quotedThreads,
        awardedRfqs: entry.awardedRfqs,
        awardedQuotes: entry.awardedQuotes,
        awardedValue: entry.awardedValue,
        responseRate,
        conversionRate,
        winRate,
        avgQuotedPrice: entry.avgQuotedPrice,
        avgAwardedPrice: entry.avgAwardedPrice,
        avgDiscountPct: entry.avgDiscountPct,
        avgResponseTatHours: entry.avgResponseTatHours,
        onTimePct,
        avgPriceRatio: entry.avgPriceRatio,
        score,
        scoreBreakdown: {
          winRate: Math.round(winComponent * 10) / 10,
          responseRate: Math.round(responseComponent * 10) / 10,
          speed: Math.round(speed * 10) / 10,
          price: Math.round(price * 10) / 10,
          onTime: Math.round(onTimeComponent * 10) / 10,
        },
        rank: 0,
        sparkline: keys.map((key) => entry.sparklineMap.get(key) ?? 0),
      };
    })
    .sort(
      (a, b) =>
        b.score - a.score ||
        b.awardedValue - a.awardedValue ||
        b.invitations - a.invitations ||
        a.vendorName.localeCompare(b.vendorName),
    )
    .map((row, index) => ({ ...row, rank: index + 1 }));

  return {
    filters: filterEcho(filters),
    vendors,
    scoreFormula:
      "30% win rate + 20% response rate + 20% response speed + 15% price competitiveness + 15% on-time response",
  };
}

// ---------------------------------------------------------------------------
// Turnaround time
// ---------------------------------------------------------------------------

interface TatStatsRow {
  count: number;
  avg_hours: number | null;
  median_hours: number | null;
}

function tatStats(row: TatStatsRow | undefined): AnalyticsTat["overall"] {
  return {
    count: Number(row?.count ?? 0),
    avgHours: round(row?.avg_hours ?? null, 2),
    medianHours: round(row?.median_hours ?? null, 2),
  };
}

export async function analyticsTat(input: AnalyticsInput): Promise<AnalyticsTat> {
  const filters = resolveFilters(input);
  const settings = await getSettings();
  const slaHours = settings.alertRfqSlaHours;
  const gran = granSql(filters);

  const firstCte = Prisma.sql`
    ${enrichedCte(filters)},
    ${firstQuoteCte()},
    first AS (
      SELECT
        e.id AS "rfqId",
        f."vendorId",
        f."submittedAt",
        e."sentAt",
        EXTRACT(EPOCH FROM (f."submittedAt" - f."invitedAt"))::double precision / 3600.0 AS hours
      FROM enriched e
      JOIN first_quote f ON f."rfqId" = e.id
      WHERE e."sentAt" IS NOT NULL AND f."submittedAt" >= f."invitedAt"
    )
  `;

  const [overallRows, cycleRows, vendorRows, distributionRows, heatmapRows, seriesRows] =
    await Promise.all([
      prisma.$queryRaw<TatStatsRow[]>(Prisma.sql`
        ${firstCte}
        SELECT
          COUNT(*)::int AS count,
          AVG(hours) AS avg_hours,
          percentile_cont(0.5) WITHIN GROUP (ORDER BY hours) AS median_hours
        FROM first
      `),
      prisma.$queryRaw<TatStatsRow[]>(Prisma.sql`
        ${enrichedCte(filters)},
        ${awardCte()},
        cycle AS (
          SELECT
            EXTRACT(EPOCH FROM (a."awardedAt" - e."sentAt"))::double precision / 3600.0 AS hours
          FROM enriched e
          JOIN award a ON a."rfqId" = e.id
          WHERE e."sentAt" IS NOT NULL AND a."awardedAt" >= e."sentAt"
        )
        SELECT
          COUNT(*)::int AS count,
          AVG(hours) AS avg_hours,
          percentile_cont(0.5) WITHIN GROUP (ORDER BY hours) AS median_hours
        FROM cycle
      `),
      prisma.$queryRaw<
        Array<{
          vendorId: string;
          vendorName: string | null;
          count: number;
          avgHours: number | null;
          medianHours: number | null;
          onTimePct: number | null;
        }>
      >(Prisma.sql`
        ${firstCte},
        vendor_first AS (
          SELECT
            "vendorId",
            "rfqId",
            MIN("submittedAt") AS submitted_at,
            MIN(hours) AS hours
          FROM first
          GROUP BY "vendorId", "rfqId"
        )
        SELECT
          vf."vendorId" AS "vendorId",
          v.name AS "vendorName",
          COUNT(*)::int AS count,
          AVG(vf.hours) AS "avgHours",
          percentile_cont(0.5) WITHIN GROUP (ORDER BY vf.hours) AS "medianHours",
          AVG(CASE WHEN vf.hours <= ${slaHours} THEN 1.0 ELSE 0.0 END) * 100 AS "onTimePct"
        FROM vendor_first vf
        JOIN vendors v ON v.id = vf."vendorId"
        GROUP BY vf."vendorId", v.name
        ORDER BY count DESC, v.name ASC
      `),
      prisma.$queryRaw<Array<{ bucket: string; count: number }>>(Prisma.sql`
        ${firstCte}
        SELECT
          CASE
            WHEN hours < 6 THEN '0-6h'
            WHEN hours < 12 THEN '6-12h'
            WHEN hours < 24 THEN '12-24h'
            WHEN hours < 48 THEN '1-2d'
            WHEN hours < 72 THEN '2-3d'
            WHEN hours < 168 THEN '3-7d'
            ELSE '7d+'
          END AS bucket,
          COUNT(*)::int AS count
        FROM first
        GROUP BY bucket
      `),
      prisma.$queryRaw<
        Array<{ day: number; hour: number; count: number; avgHours: number | null }>
      >(Prisma.sql`
        ${firstCte}
        SELECT
          EXTRACT(DOW FROM submitted_at)::int AS day,
          EXTRACT(HOUR FROM submitted_at)::int AS hour,
          COUNT(*)::int AS count,
          AVG(hours) AS "avgHours"
        FROM (
          SELECT
            f."submittedAt" AS submitted_at,
            EXTRACT(EPOCH FROM (f."submittedAt" - f."invitedAt"))::double precision / 3600.0 AS hours
          FROM enriched e
          JOIN first_quote f ON f."rfqId" = e.id
          WHERE e."sentAt" IS NOT NULL AND f."submittedAt" >= f."invitedAt"
        ) x
        GROUP BY day, hour
        ORDER BY day, hour
      `),
      prisma.$queryRaw<
        Array<{
          bucket: Date;
          count: number;
          avgHours: number | null;
          medianHours: number | null;
        }>
      >(Prisma.sql`
        ${firstCte}
        SELECT
          date_trunc(${gran}, submitted_at) AS bucket,
          COUNT(*)::int AS count,
          AVG(hours) AS "avgHours",
          percentile_cont(0.5) WITHIN GROUP (ORDER BY hours) AS "medianHours"
        FROM (
          SELECT
            f."submittedAt" AS submitted_at,
            EXTRACT(EPOCH FROM (f."submittedAt" - f."invitedAt"))::double precision / 3600.0 AS hours
          FROM enriched e
          JOIN first_quote f ON f."rfqId" = e.id
          WHERE e."sentAt" IS NOT NULL AND f."submittedAt" >= f."invitedAt"
        ) x
        GROUP BY bucket
        ORDER BY bucket
      `),
    ]);

  const distributionCounts = new Map(
    distributionRows.map((row) => [row.bucket, Number(row.count)]),
  );
  const distributionOrder = [
    ["0-6h", "0–6 hours"],
    ["6-12h", "6–12 hours"],
    ["12-24h", "12–24 hours"],
    ["1-2d", "1–2 days"],
    ["2-3d", "2–3 days"],
    ["3-7d", "3–7 days"],
    ["7d+", "7+ days"],
  ] as const;

  return {
    filters: filterEcho(filters),
    slaHours,
    overall: tatStats(overallRows[0]),
    cycle: tatStats(cycleRows[0]),
    byVendor: vendorRows.map((row) => ({
      vendorId: row.vendorId,
      vendorName: row.vendorName?.trim() || "Unnamed vendor",
      count: Number(row.count),
      avgHours: round(row.avgHours, 2),
      medianHours: round(row.medianHours, 2),
      onTimePct: row.onTimePct === null ? null : Math.round(Number(row.onTimePct) * 10) / 10,
    })),
    distribution: distributionOrder.map(([bucket, label]) => ({
      bucket,
      label,
      count: distributionCounts.get(bucket) ?? 0,
    })),
    heatmap: heatmapRows.map((row) => ({
      day: Number(row.day),
      hour: Number(row.hour),
      count: Number(row.count),
      avgHours: round(row.avgHours, 2),
    })),
    series: seriesRows.map((row) => ({
      bucket: row.bucket.toISOString(),
      count: Number(row.count),
      avgHours: round(row.avgHours, 2),
      medianHours: round(row.medianHours, 2),
    })),
  };
}

// ---------------------------------------------------------------------------
// Lost opportunity
// ---------------------------------------------------------------------------

interface LostOverallRow {
  closed: number;
  lost: number;
  lost_value: number;
}

export async function analyticsLost(input: AnalyticsInput): Promise<AnalyticsLost> {
  const filters = resolveFilters(input);
  const gran = granSql(filters);

  const [overallRows, reasonRows, statusRows, seriesRows] = await Promise.all([
    prisma.$queryRaw<LostOverallRow[]>(Prisma.sql`
      ${enrichedCte(filters)}
      SELECT
        (SELECT COUNT(*)::int FROM enriched e WHERE e.is_closed) AS closed,
        (
          SELECT COUNT(*)::int FROM closed c
          WHERE c.is_closed AND c.status <> 'AWARDED'
        ) AS lost,
        (
          SELECT COALESCE(SUM(x.value), 0)::double precision
          FROM (
            SELECT (
              SELECT COALESCE(MAX(q."totalQuotedValue"), 0)
              FROM quotations q
              WHERE q."rfqId" = c.id AND q."isLatest" = TRUE
            ) AS value
            FROM closed c
            WHERE c.is_closed AND c.status <> 'AWARDED'
          ) x
        ) AS lost_value
    `),
    prisma.$queryRaw<Array<{ reason: string; count: number; value: number }>>(Prisma.sql`
      ${enrichedCte(filters)}
      SELECT
        c.loss_reason AS reason,
        COUNT(*)::int AS count,
        COALESCE(
          SUM((
            SELECT COALESCE(MAX(q."totalQuotedValue"), 0)
            FROM quotations q
            WHERE q."rfqId" = c.id AND q."isLatest" = TRUE
          )),
          0
        )::double precision AS value
      FROM closed c
      WHERE c.is_closed AND c.status <> 'AWARDED'
      GROUP BY c.loss_reason
      ORDER BY count DESC, reason ASC
    `),
    prisma.$queryRaw<Array<{ status: string; count: number }>>(Prisma.sql`
      ${enrichedCte(filters)}
      SELECT c.status::text AS status, COUNT(*)::int AS count
      FROM closed c
      WHERE c.is_closed AND c.status <> 'AWARDED'
      GROUP BY c.status
    `),
    prisma.$queryRaw<Array<{ bucket: Date; lost: number; closed: number }>>(Prisma.sql`
      ${enrichedCte(filters)}
      SELECT
        date_trunc(${gran}, COALESCE(c."cancelledAt", c."sentAt", c."createdAt")) AS bucket,
        COUNT(*) FILTER (WHERE c.status <> 'AWARDED')::int AS lost,
        COUNT(*)::int AS closed
      FROM enriched c
      WHERE c.is_closed
      GROUP BY bucket
      ORDER BY bucket
    `),
  ]);

  const overall = overallRows[0] ?? { closed: 0, lost: 0, lost_value: 0 };
  return {
    filters: filterEcho(filters),
    overall: {
      closed: Number(overall.closed),
      lost: Number(overall.lost),
      lostRate: percent(Number(overall.lost), Number(overall.closed)),
      lostValue: Number(overall.lost_value),
    },
    reasons: reasonRows.map((row) => ({
      reason: row.reason,
      count: Number(row.count),
      value: Number(row.value),
    })),
    byStatus: statusRows.map((row) => ({
      status: row.status,
      count: Number(row.count),
    })),
    series: seriesRows.map((row) => ({
      bucket: row.bucket.toISOString(),
      lost: Number(row.lost),
      closed: Number(row.closed),
      lostRate: percent(Number(row.lost), Number(row.closed)),
    })),
  };
}

// ---------------------------------------------------------------------------
// Negotiation
// ---------------------------------------------------------------------------

interface NegotiationOverallRow {
  quoted_threads: number;
  countered_threads: number;
  accepted_counters: number;
  avg_reduction_pct: number | null;
  savings: number;
}

export async function analyticsNegotiation(input: AnalyticsInput): Promise<AnalyticsNegotiation> {
  const filters = resolveFilters(input);

  const base = Prisma.sql`
    ${enrichedCte(filters)},
    ${firstQuoteCte()},
    ${awardedQuotesCte()},
    threads AS (
      SELECT
        t.id,
        t."vendorId",
        t.status,
        EXISTS (
          SELECT 1 FROM quotations q
          WHERE q."threadId" = t.id AND q."offeredBy" = 'VENDOR'
        ) AS quoted,
        EXISTS (
          SELECT 1 FROM quotations q
          WHERE q."threadId" = t.id AND q."offeredBy" = 'SML'
        ) AS countered,
        (
          SELECT q."totalQuotedValue" FROM quotations q
          WHERE q."threadId" = t.id AND q."offeredBy" = 'VENDOR'
          ORDER BY q.version ASC LIMIT 1
        ) AS first_value,
        (
          SELECT q."totalQuotedValue" FROM quotations q
          WHERE q."threadId" = t.id AND q."offeredBy" = 'VENDOR'
          ORDER BY q.version DESC LIMIT 1
        ) AS last_value
      FROM quote_threads t
      JOIN cohort c ON c.id = t."rfqId"
    ),
    stats AS (
      SELECT
        COUNT(*) FILTER (WHERE quoted)::int AS quoted_threads,
        COUNT(*) FILTER (WHERE quoted AND countered)::int AS countered_threads,
        COUNT(*) FILTER (
          WHERE quoted AND countered AND status IN ('VENDOR_ACCEPTED', 'AWARDED')
        )::int AS accepted_counters,
        AVG(
          CASE
            WHEN quoted AND countered AND first_value > 0 AND last_value IS NOT NULL
            THEN GREATEST((first_value - last_value) / first_value, 0) * 100
          END
        ) AS avg_reduction_pct
      FROM threads
    ),
    savings AS (
      SELECT COALESCE(
        SUM(GREATEST(f."firstValue" - aq."totalQuotedValue", 0)),
        0
      )::double precision AS value
      FROM awarded_quotes aq
      JOIN first_quote f ON f."threadId" = aq."threadId"
    )
  `;

  const [overallRows, vendorRows] = await Promise.all([
    prisma.$queryRaw<NegotiationOverallRow[]>(Prisma.sql`
      ${base}
      SELECT s.*, sv.value AS savings
      FROM stats s
      CROSS JOIN savings sv
    `),
    prisma.$queryRaw<
      Array<{
        vendorId: string;
        vendorName: string | null;
        quotedThreads: number;
        counteredThreads: number;
        acceptedCounters: number;
        avgReductionPct: number | null;
        savings: number;
      }>
    >(Prisma.sql`
      ${base},
      savings_by_vendor AS (
        SELECT
          aq."vendorId",
          COALESCE(SUM(GREATEST(f."firstValue" - aq."totalQuotedValue", 0)), 0)::double precision AS savings
        FROM awarded_quotes aq
        JOIN first_quote f ON f."threadId" = aq."threadId"
        GROUP BY aq."vendorId"
      )
      SELECT
        t."vendorId" AS "vendorId",
        v.name AS "vendorName",
        COUNT(*) FILTER (WHERE t.quoted)::int AS "quotedThreads",
        COUNT(*) FILTER (WHERE t.quoted AND t.countered)::int AS "counteredThreads",
        COUNT(*) FILTER (
          WHERE t.quoted AND t.countered AND t.status IN ('VENDOR_ACCEPTED', 'AWARDED')
        )::int AS "acceptedCounters",
        AVG(
          CASE
            WHEN t.quoted AND t.countered AND t.first_value > 0 AND t.last_value IS NOT NULL
            THEN GREATEST((t.first_value - t.last_value) / t.first_value, 0) * 100
          END
        ) AS "avgReductionPct",
        COALESCE(s.savings, 0) AS savings
      FROM threads t
      JOIN vendors v ON v.id = t."vendorId"
      LEFT JOIN savings_by_vendor s ON s."vendorId" = t."vendorId"
      GROUP BY t."vendorId", v.name, s.savings
      ORDER BY "counteredThreads" DESC, v.name ASC
    `),
  ]);

  const overall = overallRows[0] ?? {
    quoted_threads: 0,
    countered_threads: 0,
    accepted_counters: 0,
    avg_reduction_pct: null,
    savings: 0,
  };

  return {
    filters: filterEcho(filters),
    overall: {
      quotedThreads: Number(overall.quoted_threads),
      counteredThreads: Number(overall.countered_threads),
      counterRate: percent(Number(overall.countered_threads), Number(overall.quoted_threads)),
      acceptedCounters: Number(overall.accepted_counters),
      counterAcceptanceRate: percent(
        Number(overall.accepted_counters),
        Number(overall.countered_threads),
      ),
      avgReductionPct: round(overall.avg_reduction_pct, 2),
      savings: Number(overall.savings),
    },
    byVendor: vendorRows.map((row) => ({
      vendorId: row.vendorId,
      vendorName: row.vendorName?.trim() || "Unnamed vendor",
      quotedThreads: Number(row.quotedThreads),
      counteredThreads: Number(row.counteredThreads),
      counterRate: percent(Number(row.counteredThreads), Number(row.quotedThreads)),
      acceptedCounters: Number(row.acceptedCounters),
      counterAcceptanceRate: percent(Number(row.acceptedCounters), Number(row.counteredThreads)),
      avgReductionPct: round(row.avgReductionPct, 2),
      savings: Number(row.savings),
    })),
  };
}

// ---------------------------------------------------------------------------
// Sales-user performance (admin only)
// ---------------------------------------------------------------------------

export async function analyticsSalesUsers(input: AnalyticsInput): Promise<AnalyticsSalesUsers> {
  const filters = resolveFilters(input);
  if (filters.actor.role !== "admin_user") {
    return { filters: filterEcho(filters), users: [] };
  }

  const rows = await prisma.$queryRaw<
    Array<{
      userId: string;
      name: string;
      email: string;
      rfqsCreated: number;
      rfqsSent: number;
      awarded: number;
      closed: number;
      lost: number;
      avgCycleHours: number | null;
    }>
  >(Prisma.sql`
    ${enrichedCte(filters)},
    ${awardCte()},
    agg AS (
      SELECT
        e."createdById" AS user_id,
        COUNT(*)::int AS "rfqsCreated",
        COUNT(*) FILTER (
          WHERE e."sentAt" IS NOT NULL AND e.status NOT IN ('DRAFT', 'CANCELLED')
        )::int AS "rfqsSent",
        COUNT(*) FILTER (WHERE e.status = 'AWARDED')::int AS awarded,
        COUNT(*) FILTER (WHERE e.is_closed)::int AS closed,
        COUNT(*) FILTER (WHERE e.is_closed AND e.status <> 'AWARDED')::int AS lost,
        AVG(
          EXTRACT(EPOCH FROM (a."awardedAt" - e."sentAt"))::double precision / 3600.0
        ) FILTER (WHERE a."awardedAt" IS NOT NULL AND e."sentAt" IS NOT NULL) AS "avgCycleHours"
      FROM enriched e
      LEFT JOIN award a ON a."rfqId" = e.id
      GROUP BY e."createdById"
    )
    SELECT
      u.id AS "userId",
      COALESCE(NULLIF(BTRIM(u."fullName"), ''), u.email) AS name,
      u.email,
      COALESCE(agg."rfqsCreated", 0)::int AS "rfqsCreated",
      COALESCE(agg."rfqsSent", 0)::int AS "rfqsSent",
      COALESCE(agg.awarded, 0)::int AS awarded,
      COALESCE(agg.closed, 0)::int AS closed,
      COALESCE(agg.lost, 0)::int AS lost,
      agg."avgCycleHours"
    FROM users u
    LEFT JOIN agg ON agg.user_id = u.id
    WHERE u.role = 'sales_user' AND u."isActive" = TRUE
      ${filters.salesUserId ? Prisma.sql`AND u.id = ${filters.salesUserId}` : Prisma.empty}
    ORDER BY "rfqsCreated" DESC, name ASC
  `);

  return {
    filters: filterEcho(filters),
    users: rows.map((row) => ({
      userId: row.userId,
      name: row.name,
      email: row.email,
      rfqsCreated: Number(row.rfqsCreated),
      rfqsSent: Number(row.rfqsSent),
      awarded: Number(row.awarded),
      closed: Number(row.closed),
      lost: Number(row.lost),
      conversionRate: percent(Number(row.awarded), Number(row.rfqsCreated)),
      lostRate: percent(Number(row.lost), Number(row.closed)),
      avgCycleHours: round(row.avgCycleHours, 2),
    })),
  };
}

// ---------------------------------------------------------------------------
// Demand vs supply by crane type and capacity band
// ---------------------------------------------------------------------------

export interface AnalyticsCoverage {
  filters: AnalyticsFilterEcho;
  categories: Array<{
    code: string;
    name: string;
    /** "≤100 t", "100–300 t", "300 t+" or "Any capacity". */
    band: string;
    /** Enquiry lines asking for this type and band, enquiries created in the period. */
    lines: number;
    booked: number;
    cancelled: number;
    /** Still being sourced: not booked and not cancelled. */
    unsourced: number;
    /** Vendor cranes of this type and band (approved vendor, active, approved). */
    matchingCranes: number;
    matchingVendors: number;
    /** Of those, free today: Available, MOB or DEMOB with no reservation covering today. */
    freeNow: number;
  }>;
}

const BAND_SQL = (column: Prisma.Sql) => Prisma.sql`
  CASE
    WHEN ${column} IS NULL THEN 'Any capacity'
    WHEN ${column} <= 100 THEN '≤100 t'
    WHEN ${column} <= 300 THEN '100–300 t'
    ELSE '300 t+'
  END
`;

/**
 * What customers asked for against what vendors can supply. Demand is the
 * enquiry lines of enquiries created in the period; supply is today's vendor
 * fleet of the same crane type and capacity band, and how much of it is free
 * today. Only type-and-band pairs somebody asked for are listed.
 */
export async function analyticsCoverage(input: AnalyticsInput): Promise<AnalyticsCoverage> {
  const filters = resolveFilters(input);
  const rows = await prisma.$queryRaw<
    Array<{
      code: string;
      name: string | null;
      band: string;
      lines: number;
      booked: number;
      cancelled: number;
      matchingCranes: number;
      matchingVendors: number;
      freeNow: number;
    }>
  >(Prisma.sql`
    WITH demand AS (
      SELECT
        l."craneTypeCode" AS code,
        ${BAND_SQL(Prisma.sql`l."capacityT"`)} AS band,
        COUNT(*)::int AS lines,
        COUNT(*) FILTER (
          WHERE l."trailStatus" IN ('BOOKED', 'VENDOR_FINALISED', 'CLOSED', 'FULFILLED_INTERNALLY')
        )::int AS booked,
        COUNT(*) FILTER (WHERE l."trailStatus" = 'CANCELLED')::int AS cancelled
      FROM enquiry_line_items l
      JOIN enquiries e ON e.id = l."enquiryId"
      WHERE e."createdAt" >= ${filters.from}
        AND e."createdAt" <= ${filters.to}
        AND l."craneTypeCode" IS NOT NULL
        ${filters.category ? Prisma.sql`AND l."craneTypeCode" = ${filters.category}` : Prisma.empty}
        ${filters.salesUserId ? Prisma.sql`AND e."createdById" = ${filters.salesUserId}` : Prisma.empty}
      GROUP BY 1, 2
    ),
    supply AS (
      SELECT
        cr."typeOfCraneCode" AS code,
        ${BAND_SQL(Prisma.sql`cr."capacityT"`)} AS band,
        COUNT(*)::int AS "matchingCranes",
        COUNT(DISTINCT cr."vendorId")::int AS "matchingVendors",
        COUNT(*) FILTER (
          WHERE cr."currentStatus" IN ('AVAILABLE', 'MOB', 'DEMOB')
            AND NOT EXISTS (
              SELECT 1 FROM reservations res
              WHERE res."craneId" = cr.id
                AND res.status = 'ACTIVE'
                AND res."startDate" <= CURRENT_DATE
                AND res."endDate" >= CURRENT_DATE
            )
        )::int AS "freeNow"
      FROM cranes cr
      JOIN vendors v ON v.id = cr."vendorId"
      WHERE cr."isActive" = TRUE
        AND cr."approvalStatus" = 'APPROVED'
        AND cr."ownershipType" = 'VENDOR'
        AND v."onboardingStatus" = 'APPROVED'
      GROUP BY
      -- The type-wide total (band NULL) serves lines with no capacity given.
      GROUPING SETS ((1, 2), (1))
    )
    SELECT
      d.code,
      ct.name,
      d.band,
      d.lines,
      d.booked,
      d.cancelled,
      COALESCE(s."matchingCranes", 0)::int AS "matchingCranes",
      COALESCE(s."matchingVendors", 0)::int AS "matchingVendors",
      COALESCE(s."freeNow", 0)::int AS "freeNow"
    FROM demand d
    LEFT JOIN crane_types ct ON ct.code = d.code
    LEFT JOIN supply s
      ON s.code = d.code
      AND (CASE WHEN d.band = 'Any capacity' THEN s.band IS NULL ELSE s.band = d.band END)
  `);

  const categories = rows
    .map((row) => {
      const lines = Number(row.lines);
      const booked = Number(row.booked);
      const cancelled = Number(row.cancelled);
      return {
        code: row.code,
        name: row.name?.trim() || row.code,
        band: row.band,
        lines,
        booked,
        cancelled,
        unsourced: Math.max(0, lines - booked - cancelled),
        matchingCranes: Number(row.matchingCranes),
        matchingVendors: Number(row.matchingVendors),
        freeNow: Number(row.freeNow),
      };
    })
    .sort((a, b) => b.unsourced - a.unsourced || b.lines - a.lines || a.name.localeCompare(b.name));

  return { filters: filterEcho(filters), categories };
}
