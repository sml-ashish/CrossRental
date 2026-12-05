import { api } from "@/lib/api";
import {
  addDaysIso,
  formatDay,
  formatDuration,
  formatMoney,
  formatNumber,
  formatPercent,
  isoDay,
  parseIsoDay,
  type ResolvedPeriod,
} from "@/lib/reportView";

/**
 * Vendor analytics wire shapes and the URL-backed filter contract.
 *
 * The backend scopes every request to the signed-in vendor. There is no vendor
 * id in these filters, so the browser cannot ask for another company's figures.
 */

export type VendorOutcome = "WON" | "LOST" | "OPEN";
export type VendorOutcomeFilter = VendorOutcome | "MISSED";
export type VendorAnalyticsGranularity = "week" | "month";
export type VendorAnalyticsPeriod = "30d" | "90d" | "fy" | "custom";
export type VendorHistorySort =
  | "invitedAt"
  | "rfqNumber"
  | "quotedValue"
  | "awardedValue"
  | "tatHours"
  | "outcome";

export const VENDOR_ANALYTICS_PERIODS: Array<{
  value: VendorAnalyticsPeriod;
  label: string;
  short: string;
}> = [
  { value: "30d", label: "Last 30 days", short: "30D" },
  { value: "90d", label: "Last 90 days", short: "90D" },
  { value: "fy", label: "This financial year", short: "FY" },
  { value: "custom", label: "Custom range", short: "Custom" },
];

export const VENDOR_OUTCOMES: Array<{ value: VendorOutcomeFilter; label: string }> = [
  { value: "WON", label: "Won" },
  { value: "LOST", label: "Lost" },
  { value: "OPEN", label: "Open" },
  { value: "MISSED", label: "No response" },
];

export const VENDOR_HISTORY_SORTS: Array<{ value: VendorHistorySort; label: string }> = [
  { value: "invitedAt", label: "Date" },
  { value: "rfqNumber", label: "RFQ" },
  { value: "quotedValue", label: "My quote" },
  { value: "awardedValue", label: "Awarded" },
  { value: "tatHours", label: "Response time" },
  { value: "outcome", label: "Outcome" },
];

export interface VendorMetricValue {
  value: number | null;
  previous: number | null;
  delta: number | null;
  deltaPct: number | null;
}

export interface VendorFilterEcho {
  from: string;
  to: string;
  outcome: VendorOutcomeFilter | null;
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
  outcomes: Array<{ key: VendorOutcomeFilter; label: string; count: number }>;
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
  outcome: VendorOutcomeFilter;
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

export interface VendorAnalyticsSearchState {
  period: VendorAnalyticsPeriod;
  from: string | null;
  to: string | null;
  outcome: VendorOutcomeFilter | "";
  granularity: VendorAnalyticsGranularity;
}

export interface VendorAnalyticsFilters {
  from: string;
  to: string;
  outcome?: VendorOutcomeFilter;
  granularity: VendorAnalyticsGranularity;
}

const PERIODS = VENDOR_ANALYTICS_PERIODS.map((option) => option.value);
const OUTCOMES = VENDOR_OUTCOMES.map((option) => option.value);

function isoOrNull(value: unknown): string | null {
  return typeof value === "string" && parseIsoDay(value) ? value : null;
}

export function parseVendorAnalyticsSearch(
  search: Record<string, unknown>,
): VendorAnalyticsSearchState {
  return {
    period: PERIODS.find((candidate) => candidate === search.period) ?? "30d",
    from: isoOrNull(search.from),
    to: isoOrNull(search.to),
    outcome: OUTCOMES.find((candidate) => candidate === search.outcome) ?? "",
    granularity: search.granularity === "month" ? "month" : "week",
  };
}

/** The Indian financial year starts on 1 April. */
function financialYearStart(now: Date): Date {
  const year = now.getFullYear();
  return now.getMonth() >= 3 ? new Date(year, 3, 1) : new Date(year - 1, 3, 1);
}

export function resolveVendorAnalyticsPeriod(
  state: Pick<VendorAnalyticsSearchState, "period" | "from" | "to">,
  now: Date = new Date(),
): ResolvedPeriod {
  const today = isoDay(now);
  switch (state.period) {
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

export function vendorAnalyticsSearchParams(
  state: VendorAnalyticsSearchState,
  range: ResolvedPeriod,
): Record<string, string> {
  const params: Record<string, string> = {
    period: state.period,
    from: range.from ?? isoDay(new Date()),
    to: range.to ?? isoDay(new Date()),
    granularity: state.granularity,
  };
  if (state.outcome) params.outcome = state.outcome;
  return params;
}

export function vendorAnalyticsFilters(
  state: VendorAnalyticsSearchState,
  range: ResolvedPeriod,
): VendorAnalyticsFilters {
  return {
    from: range.from ?? isoDay(new Date()),
    to: range.to ?? isoDay(new Date()),
    ...(state.outcome ? { outcome: state.outcome } : {}),
    granularity: state.granularity,
  };
}

function baseQuery(filters: VendorAnalyticsFilters): URLSearchParams {
  const params = new URLSearchParams({
    from: filters.from,
    to: filters.to,
    granularity: filters.granularity,
  });
  if (filters.outcome) params.set("outcome", filters.outcome);
  return params;
}

export async function loadVendorAnalyticsSummary(
  filters: VendorAnalyticsFilters,
): Promise<VendorAnalyticsSummary> {
  return api<VendorAnalyticsSummary>(
    `/vendor/analytics/summary?${baseQuery(filters).toString()}`,
  );
}

export async function loadVendorAnalyticsAttention(
  filters: VendorAnalyticsFilters,
): Promise<VendorAnalyticsAttention> {
  return api<VendorAnalyticsAttention>(
    `/vendor/analytics/attention?${baseQuery(filters).toString()}`,
  );
}

export interface VendorHistoryQuery extends VendorAnalyticsFilters {
  search?: string;
  sort: VendorHistorySort;
  direction: "asc" | "desc";
  page: number;
  pageSize: number;
}

export async function loadVendorAnalyticsHistory(
  query: VendorHistoryQuery,
): Promise<VendorAnalyticsHistory> {
  const params = baseQuery(query);
  if (query.search?.trim()) params.set("q", query.search.trim());
  params.set("sort", query.sort);
  params.set("direction", query.direction);
  params.set("page", String(query.page));
  params.set("pageSize", String(query.pageSize));
  return api<VendorAnalyticsHistory>(`/vendor/analytics/history?${params.toString()}`);
}

// ---------------------------------------------------------------------------
// display helpers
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

export function formatBucket(
  bucket: string,
  granularity: VendorAnalyticsGranularity,
): string {
  const date = new Date(bucket);
  if (Number.isNaN(date.getTime())) return bucket;
  const month = MONTHS_SHORT[date.getUTCMonth()] ?? "Jan";
  if (granularity === "month") return `${month} ${String(date.getUTCFullYear()).slice(2)}`;
  return `Wk ${date.getUTCDate()} ${month}`;
}

export function formatCompactMoney(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "—";
  if (Math.abs(value) >= 1_00_00_000) return `₹${(value / 1_00_00_000).toFixed(2)} Cr`;
  if (Math.abs(value) >= 1_00_000) return `₹${(value / 1_00_000).toFixed(2)} L`;
  if (Math.abs(value) >= 1_000) return `₹${(value / 1_000).toFixed(1)}K`;
  return `₹${Math.round(value).toLocaleString("en-IN")}`;
}

export function formatCountdown(hoursLeft: number): string {
  if (!Number.isFinite(hoursLeft)) return "—";
  if (hoursLeft < 0) return `Overdue by ${formatDuration(Math.abs(hoursLeft))}`;
  if (hoursLeft < 1) return `${Math.max(1, Math.round(hoursLeft * 60))} min left`;
  if (hoursLeft < 24) return `${Math.round(hoursLeft)} h left`;
  return `${Math.round(hoursLeft / 24)} days left`;
}

export function outcomeTone(
  outcome: VendorOutcomeFilter,
): "emerald" | "red" | "neutral" | "amber" {
  switch (outcome) {
    case "WON":
      return "emerald";
    case "LOST":
      return "red";
    case "OPEN":
      return "neutral";
    case "MISSED":
      return "amber";
  }
}

export { formatDay, formatDuration, formatMoney, formatNumber, formatPercent };

// ---------------------------------------------------------------------------
// CSV
// ---------------------------------------------------------------------------

function csvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return "";
  const text = String(value);
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function downloadVendorHistoryCsv(rows: VendorHistoryRow[]): void {
  const header = [
    "RFQ",
    "Category",
    "Site",
    "Received",
    "Quoted",
    "My quote",
    "Awarded",
    "Awarded value",
    "Outcome",
    "Status",
    "Response hours",
  ];
  const lines = [
    "CrossRental vendor RFQ history",
    `Generated,${new Date().toISOString()}`,
    "",
    header.map(csvCell).join(","),
    ...rows.map((row) =>
      [
        row.rfqNumber,
        row.craneTypeName,
        row.siteLocation,
        row.invitedAt,
        row.quotedAt,
        row.quotedValue,
        row.awardedAt,
        row.awardedValue,
        row.outcome,
        row.status,
        row.tatHours,
      ]
        .map(csvCell)
        .join(","),
    ),
  ];
  const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "crossrental-vendor-rfq-history.csv";
  anchor.click();
  URL.revokeObjectURL(url);
}
