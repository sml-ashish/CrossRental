import { api } from "@/lib/api";
import {
  formatDuration,
  formatMoney,
  formatNumber,
  formatPercent,
  isoDay,
  parseIsoDay,
  previousRange,
  type DateRange,
  type ResolvedPeriod,
} from "@/lib/reportView";

/**
 * Analytics for the RFQ portal.
 *
 * The server owns every number and applies the caller's scope. This module only
 * describes the wire shapes, resolves the URL-backed period and exposes the
 * export helpers the screen needs. Nothing here filters rows by role.
 */

export type AnalyticsGranularity = "day" | "week" | "month";
export type AnalyticsStatus = "DRAFT" | "OPEN" | "AWARDED" | "CANCELLED";
export type AnalyticsPeriod = "7d" | "30d" | "90d" | "fy" | "custom";

export const ANALYTICS_PERIODS: Array<{ value: AnalyticsPeriod; label: string }> = [
  { value: "7d", label: "Last 7 days" },
  { value: "30d", label: "Last 30 days" },
  { value: "90d", label: "Last 90 days" },
  { value: "fy", label: "This financial year" },
  { value: "custom", label: "Custom range" },
];

export const ANALYTICS_GRANULARITIES: Array<{ value: AnalyticsGranularity; label: string }> = [
  { value: "day", label: "Daily" },
  { value: "week", label: "Weekly" },
  { value: "month", label: "Monthly" },
];

export const ANALYTICS_STATUSES: Array<{ value: AnalyticsStatus; label: string }> = [
  { value: "DRAFT", label: "Draft" },
  { value: "OPEN", label: "Open" },
  { value: "AWARDED", label: "Awarded" },
  { value: "CANCELLED", label: "Cancelled" },
];

export interface AnalyticsFilters {
  from: string;
  to: string;
  vendorId?: string;
  salesUserId?: string;
  category?: string;
  status?: AnalyticsStatus;
  granularity: AnalyticsGranularity;
  compare: boolean;
}

export interface AnalyticsFilterEcho {
  from: string;
  to: string;
  vendorId: string | null;
  salesUserId: string | null;
  category: string | null;
  status: AnalyticsStatus | null;
  granularity: AnalyticsGranularity;
  compare: boolean;
}

export interface MetricValue {
  value: number | null;
  previous: number | null;
  delta: number | null;
  deltaPct: number | null;
}

export interface FunnelStage {
  stage: string;
  label: string;
  count: number;
  rate: number | null;
}

export interface AnalyticsOptions {
  vendors: Array<{ id: string; name: string }>;
  salesUsers: Array<{ id: string; name: string; email: string }>;
  categories: Array<{ code: string; name: string }>;
}

export interface AnalyticsSummary {
  filters: AnalyticsFilterEcho;
  counts: { created: number; sent: number; awarded: number; closed: number; lost: number; cancelled?: number };
  kpis: {
    conversionRate: MetricValue;
    lostRate: MetricValue;
    avgTatHours: MetricValue;
    awardedValue: MetricValue;
    savings: MetricValue;
  };
  funnel: FunnelStage[];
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
  funnel: FunnelStage[];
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

export interface VendorScoreBreakdown {
  winRate: number;
  responseRate: number;
  speed: number;
  price: number;
  onTime: number;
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
  scoreBreakdown: VendorScoreBreakdown;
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
  series: Array<{ bucket: string; lost: number; closed: number; lostRate: number | null }>;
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

export interface AnalyticsSearchState {
  period: AnalyticsPeriod;
  from: string | null;
  to: string | null;
  vendor: string;
  sales: string;
  category: string;
  status: string;
  granularity: AnalyticsGranularity;
  compare: boolean;
}

const PERIODS = ANALYTICS_PERIODS.map((option) => option.value);
const GRANULARITIES = ANALYTICS_GRANULARITIES.map((option) => option.value);
const STATUSES = ANALYTICS_STATUSES.map((option) => option.value);

function isoOrNull(value: unknown): string | null {
  return typeof value === "string" && parseIsoDay(value) ? value : null;
}

/** Invalid parameters fall back to the default view rather than failing a link. */
export function parseAnalyticsSearch(search: Record<string, unknown>): AnalyticsSearchState {
  const period = PERIODS.find((candidate) => candidate === search.period) ?? "30d";
  const granularity =
    GRANULARITIES.find((candidate) => candidate === search.granularity) ?? "week";
  const status = STATUSES.find((candidate) => candidate === search.status) ?? "";
  return {
    period,
    from: isoOrNull(search.from),
    to: isoOrNull(search.to),
    vendor: typeof search.vendor === "string" ? search.vendor : "",
    sales: typeof search.sales === "string" ? search.sales : "",
    category: typeof search.category === "string" ? search.category : "",
    status,
    granularity,
    compare: search.compare === "1" || search.compare === true,
  };
}

function addDaysIso(value: string, days: number): string {
  const date = parseIsoDay(value);
  if (!date) return value;
  date.setDate(date.getDate() + days);
  return isoDay(date);
}

/** The Indian financial year starts on 1 April. */
function financialYearStart(now: Date): Date {
  const year = now.getFullYear();
  return now.getMonth() >= 3 ? new Date(year, 3, 1) : new Date(year - 1, 3, 1);
}

export function resolveAnalyticsPeriod(
  state: Pick<AnalyticsSearchState, "period" | "from" | "to">,
  now: Date = new Date(),
): ResolvedPeriod {
  const today = isoDay(now);
  switch (state.period) {
    case "7d":
      return { preset: "custom", from: addDaysIso(today, -6), to: today };
    case "30d":
      return { preset: "custom", from: addDaysIso(today, -29), to: today };
    case "90d":
      return { preset: "custom", from: addDaysIso(today, -89), to: today };
    case "fy":
      return { preset: "custom", from: isoDay(financialYearStart(now)), to: today };
    case "custom": {
      const from = parseIsoDay(state.from);
      const to = parseIsoDay(state.to);
      if (from && to) {
        const start = isoDay(from);
        const end = isoDay(to);
        return start <= end
          ? { preset: "custom", from: start, to: end }
          : { preset: "custom", from: end, to: start };
      }
      if (from) {
        const value = isoDay(from);
        return { preset: "custom", from: value, to: value };
      }
      if (to) {
        const value = isoDay(to);
        return { preset: "custom", from: value, to: value };
      }
      return { preset: "custom", from: addDaysIso(today, -29), to: today };
    }
  }
}

export function analyticsSearchParams(
  state: AnalyticsSearchState,
  range: ResolvedPeriod,
): Record<string, string> {
  const params: Record<string, string> = {
    period: state.period,
    from: range.from ?? "",
    to: range.to ?? "",
    granularity: state.granularity,
    compare: state.compare ? "1" : "0",
  };
  if (state.vendor) params.vendor = state.vendor;
  if (state.sales) params.sales = state.sales;
  if (state.category) params.category = state.category;
  if (state.status) params.status = state.status;
  return params;
}

export function analyticsFilters(
  state: AnalyticsSearchState,
  range: ResolvedPeriod,
  _isAdmin: boolean,
): AnalyticsFilters {
  return {
    from: range.from ?? isoDay(new Date()),
    to: range.to ?? isoDay(new Date()),
    ...(state.vendor ? { vendorId: state.vendor } : {}),
    ...(state.category ? { category: state.category } : {}),
    ...(state.status ? { status: state.status as AnalyticsStatus } : {}),
    granularity: state.granularity,
    compare: state.compare,
  };
}

function queryString(filters: AnalyticsFilters): string {
  const params = new URLSearchParams({
    from: filters.from,
    to: filters.to,
    granularity: filters.granularity,
    compare: filters.compare ? "true" : "false",
  });
  if (filters.vendorId) params.set("vendorId", filters.vendorId);
  if (filters.salesUserId) params.set("salesUserId", filters.salesUserId);
  if (filters.category) params.set("category", filters.category);
  if (filters.status) params.set("status", filters.status);
  return params.toString();
}

export async function loadAnalyticsSummary(filters: AnalyticsFilters): Promise<AnalyticsSummary> {
  return api<AnalyticsSummary>(`/analytics/summary?${queryString(filters)}`);
}

export async function loadAnalyticsConversion(
  filters: AnalyticsFilters,
): Promise<AnalyticsConversion> {
  return api<AnalyticsConversion>(`/analytics/conversion?${queryString(filters)}`);
}

export async function loadAnalyticsVendors(filters: AnalyticsFilters): Promise<AnalyticsVendors> {
  return api<AnalyticsVendors>(`/analytics/vendors?${queryString(filters)}`);
}

export interface AnalyticsCoverage {
  filters: AnalyticsFilterEcho;
  categories: Array<{
    code: string;
    name: string;
    band: string;
    lines: number;
    booked: number;
    cancelled: number;
    unsourced: number;
    matchingCranes: number;
    matchingVendors: number;
    freeNow: number;
  }>;
}

export async function loadAnalyticsCoverage(filters: AnalyticsFilters): Promise<AnalyticsCoverage> {
  return api<AnalyticsCoverage>(`/analytics/coverage?${queryString(filters)}`);
}

export async function loadAnalyticsTat(filters: AnalyticsFilters): Promise<AnalyticsTat> {
  return api<AnalyticsTat>(`/analytics/tat?${queryString(filters)}`);
}

export async function loadAnalyticsLost(filters: AnalyticsFilters): Promise<AnalyticsLost> {
  return api<AnalyticsLost>(`/analytics/lost?${queryString(filters)}`);
}

export async function loadAnalyticsNegotiation(
  filters: AnalyticsFilters,
): Promise<AnalyticsNegotiation> {
  return api<AnalyticsNegotiation>(`/analytics/negotiation?${queryString(filters)}`);
}

export async function loadAnalyticsSalesUsers(
  filters: AnalyticsFilters,
): Promise<AnalyticsSalesUsers> {
  return api<AnalyticsSalesUsers>(`/analytics/sales-users?${queryString(filters)}`);
}

/** The previous period of the same length, for KPI deltas. */
export function analyticsPreviousRange(range: ResolvedPeriod): DateRange | null {
  return range.from && range.to
    ? previousRange({ preset: "custom", from: range.from, to: range.to })
    : null;
}

// ---------------------------------------------------------------------------
// display
// ---------------------------------------------------------------------------

const MONTHS_SHORT = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

export function formatBucket(bucket: string, granularity: AnalyticsGranularity): string {
  const date = new Date(bucket);
  if (Number.isNaN(date.getTime())) return bucket;
  const month = MONTHS_SHORT[date.getUTCMonth()] ?? "Jan";
  if (granularity === "month") return `${month} ${String(date.getUTCFullYear()).slice(2)}`;
  if (granularity === "week") return `Wk ${date.getUTCDate()} ${month}`;
  return `${date.getUTCDate()} ${month}`;
}

export function formatDay(value: string | null | undefined): string {
  const date = parseIsoDay(value);
  if (!date) return "—";
  return `${date.getDate()} ${MONTHS_SHORT[date.getMonth()] ?? "Jan"} ${date.getFullYear()}`;
}

export { formatDuration, formatMoney, formatNumber, formatPercent };

// ---------------------------------------------------------------------------
// CSV export
// ---------------------------------------------------------------------------

function csvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return "";
  const text = String(value);
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function csvSection(title: string, header: string[], rows: Array<Array<string | number | null>>): string[] {
  return [title, header.map(csvCell).join(","), ...rows.map((row) => row.map(csvCell).join(",")), ""];
}

export interface AnalyticsExportData {
  summary?: AnalyticsSummary;
  conversion?: AnalyticsConversion;
  vendors?: AnalyticsVendors;
  tat?: AnalyticsTat;
  lost?: AnalyticsLost;
  negotiation?: AnalyticsNegotiation;
  sales?: AnalyticsSalesUsers;
}

/** One CSV with every section the screen shows, so the file matches the page. */
export function analyticsCsv(data: AnalyticsExportData): string {
  const lines: string[] = ["CrossRental analytics export", `Generated,${new Date().toISOString()}`, ""];
  const { summary } = data;

  if (summary) {
    lines.push(
      ...csvSection(
        "Summary",
        ["Metric", "Value", "Previous", "Change", "Change %"],
        [
          ["RFQs created", summary.counts.created, null, null, null],
          ["RFQs sent", summary.counts.sent, null, null, null],
          ["RFQs awarded", summary.counts.awarded, null, null, null],
          ["RFQs closed", summary.counts.closed, null, null, null],
          ["RFQs lost", summary.counts.lost, null, null, null],
          ["Conversion rate %", summary.kpis.conversionRate.value, summary.kpis.conversionRate.previous, summary.kpis.conversionRate.delta, summary.kpis.conversionRate.deltaPct],
          ["Lost rate %", summary.kpis.lostRate.value, summary.kpis.lostRate.previous, summary.kpis.lostRate.delta, summary.kpis.lostRate.deltaPct],
          ["Average response TAT (hours)", summary.kpis.avgTatHours.value, summary.kpis.avgTatHours.previous, summary.kpis.avgTatHours.delta, summary.kpis.avgTatHours.deltaPct],
          ["Awarded value", summary.kpis.awardedValue.value, summary.kpis.awardedValue.previous, summary.kpis.awardedValue.delta, summary.kpis.awardedValue.deltaPct],
          ["Savings", summary.kpis.savings.value, summary.kpis.savings.previous, summary.kpis.savings.delta, summary.kpis.savings.deltaPct],
        ],
      ),
      ...csvSection(
        "Funnel",
        ["Stage", "Count", "Rate %"],
        summary.funnel.map((stage) => [stage.label, stage.count, stage.rate]),
      ),
      ...csvSection(
        "Aging",
        ["Bucket", "Count"],
        summary.aging.map((bucket) => [bucket.label, bucket.count]),
      ),
    );
  }

  if (data.conversion) {
    lines.push(
      ...csvSection(
        "Conversion by period",
        ["Bucket", "Sent", "Awarded", "Lost", "Closed", "Conversion %", "Lost %"],
        data.conversion.series.map((row) => [
          row.bucket,
          row.sent,
          row.awarded,
          row.lost,
          row.closed,
          row.conversionRate,
          row.lostRate,
        ]),
      ),
      ...csvSection(
        "Conversion by category",
        ["Code", "Category", "Sent", "Awarded", "Conversion %"],
        data.conversion.byCategory.map((row) => [
          row.code,
          row.name,
          row.sent,
          row.awarded,
          row.conversionRate,
        ]),
      ),
    );
  }

  if (data.vendors) {
    lines.push(
      ...csvSection(
        "Vendor scorecard",
        [
          "Rank",
          "Vendor",
          "Score",
          "Invitations",
          "Quoted RFQs",
          "Quoted threads",
          "Awarded RFQs",
          "Response %",
          "Win %",
          "Average response TAT (hours)",
          "On time %",
          "Awarded value",
        ],
        data.vendors.vendors.map((vendor) => [
          vendor.rank,
          vendor.vendorName,
          vendor.score,
          vendor.invitations,
          vendor.quotedRfqs,
          vendor.quotedThreads,
          vendor.awardedRfqs,
          vendor.responseRate,
          vendor.winRate,
          vendor.avgResponseTatHours,
          vendor.onTimePct,
          vendor.awardedValue,
        ]),
      ),
    );
  }

  if (data.tat) {
    lines.push(
      ...csvSection(
        "Turnaround time by vendor",
        ["Vendor", "Quotes", "Average hours", "Median hours", "On time %"],
        data.tat.byVendor.map((row) => [
          row.vendorName,
          row.count,
          row.avgHours,
          row.medianHours,
          row.onTimePct,
        ]),
      ),
    );
  }

  if (data.lost) {
    lines.push(
      ...csvSection(
        "Lost opportunities",
        ["Reason", "Count", "Value"],
        data.lost.reasons.map((row) => [row.reason, row.count, row.value]),
      ),
    );
  }

  if (data.negotiation) {
    lines.push(
      ...csvSection(
        "Negotiation by vendor",
        ["Vendor", "Quoted threads", "Countered", "Counter %", "Accepted", "Acceptance %", "Average reduction %", "Savings"],
        data.negotiation.byVendor.map((row) => [
          row.vendorName,
          row.quotedThreads,
          row.counteredThreads,
          row.counterRate,
          row.acceptedCounters,
          row.counterAcceptanceRate,
          row.avgReductionPct,
          row.savings,
        ]),
      ),
    );
  }

  if (data.sales) {
    lines.push(
      ...csvSection(
        "Sales-user performance",
        ["Name", "Email", "Created", "Sent", "Awarded", "Closed", "Lost", "Conversion %", "Lost %", "Average cycle hours"],
        data.sales.users.map((row) => [
          row.name,
          row.email,
          row.rfqsCreated,
          row.rfqsSent,
          row.awarded,
          row.closed,
          row.lost,
          row.conversionRate,
          row.lostRate,
          row.avgCycleHours,
        ]),
      ),
    );
  }

  return lines.join("\n");
}

export function downloadAnalyticsCsv(data: AnalyticsExportData, filename = "crossrental-analytics.csv"): void {
  const blob = new Blob([analyticsCsv(data)], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

// ---------------------------------------------------------------------------
// PNG export
// ---------------------------------------------------------------------------

/**
 * Export one chart as a PNG without adding a screenshot dependency. Recharts
 * draws an SVG; serialising it into a canvas keeps the exact colours and text
 * the person is looking at.
 */
export async function downloadChartPng(element: HTMLElement, filename: string): Promise<void> {
  const svg = element.querySelector("svg.recharts-surface");
  if (!(svg instanceof SVGSVGElement)) {
    throw new Error("This chart is not ready to export yet.");
  }
  const rect = svg.getBoundingClientRect();
  const width = Math.max(1, Math.round(rect.width));
  const height = Math.max(1, Math.round(rect.height));
  const clone = svg.cloneNode(true) as SVGSVGElement;
  clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  clone.setAttribute("width", String(width));
  clone.setAttribute("height", String(height));
  clone.style.fontFamily = getComputedStyle(element).fontFamily;

  const background = getComputedStyle(element).backgroundColor;
  const source = new XMLSerializer().serializeToString(clone);
  const blob = new Blob([source], { type: "image/svg+xml;charset=utf-8" });
  const url = URL.createObjectURL(blob);

  try {
    const image = new Image();
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error("The chart could not be rendered."));
      image.src = url;
    });
    const scale = 2;
    const canvas = document.createElement("canvas");
    canvas.width = width * scale;
    canvas.height = height * scale;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("This browser cannot export images.");
    if (background && background !== "rgba(0, 0, 0, 0)" && background !== "transparent") {
      context.fillStyle = background;
      context.fillRect(0, 0, canvas.width, canvas.height);
    }
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!png) throw new Error("The chart could not be exported.");
    const pngUrl = URL.createObjectURL(png);
    const anchor = document.createElement("a");
    anchor.href = pngUrl;
    anchor.download = filename;
    anchor.click();
    URL.revokeObjectURL(pngUrl);
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function vendorSparkline(values: number[]): string {
  if (values.length === 0) return "";
  const max = Math.max(...values, 1);
  const width = 72;
  const height = 20;
  const step = values.length === 1 ? width : width / (values.length - 1);
  return values
    .map((value, index) => {
      const x = index * step;
      const y = height - (value / max) * (height - 2) - 1;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
}
