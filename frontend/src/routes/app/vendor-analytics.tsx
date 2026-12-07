import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowDown,
  ArrowDownRight,
  ArrowRight,
  ArrowUp,
  ArrowUpDown,
  ArrowUpRight,
  Clock,
  Download,
  Info,
  MessageSquare,
  RefreshCw,
} from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell as ChartCell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Table, TBody, TD, TH, TableEmpty } from "@/components/ui/data-table";
import { EmptyState } from "@/components/ui/empty-state";
import { PageBackButton } from "@/components/ui/page-back-button";
import { Skeleton } from "@/components/ui/skeleton";
import { SearchInput } from "@/components/ui/toolbar";
import { cn } from "@/lib/cn";
import { formatMetric, formatRange, type KpiFormat } from "@/lib/reportView";
import { chartColors, useTheme, type Theme } from "@/lib/theme";
import { VendorPage } from "@/components/vendor/vendor-page";
import {
  VENDOR_ANALYTICS_PERIODS,
  VENDOR_OUTCOMES,
  downloadVendorHistoryCsv,
  formatBucket,
  formatCompactMoney,
  formatCountdown,
  formatDay,
  formatDuration,
  formatMoney,
  formatNumber,
  formatPercent,
  loadVendorAnalyticsAttention,
  loadVendorAnalyticsHistory,
  loadVendorAnalyticsSummary,
  outcomeTone,
  parseVendorAnalyticsSearch,
  resolveVendorAnalyticsPeriod,
  vendorAnalyticsFilters,
  vendorAnalyticsSearchParams,
  type VendorAnalyticsGranularity,
  type VendorAnalyticsHistory,
  type VendorAnalyticsSearchState,
  type VendorAnalyticsSummary,
  type VendorAttentionItem,
  type VendorHistoryRow,
  type VendorHistorySort,
  type VendorMetricValue,
  type VendorOutcomeFilter,
} from "@/lib/vendorAnalytics";

/**
 * Vendor analytics.
 *
 * Three questions, in order: how much business has been won, where it is being
 * won or lost, and what is waiting on the vendor now. Every number comes from
 * /api/vendor/analytics, which scopes the read to the signed-in vendor.
 */

const BRAND = "#c4443f";
const OUTCOME_COLORS: Record<VendorOutcomeFilter, string> = {
  WON: "#15803d",
  LOST: "#dc2626",
  OPEN: "#64748b",
  MISSED: "#d97706",
};

const DATE_PRESETS = VENDOR_ANALYTICS_PERIODS.map((option) => ({
  value: option.value,
  label: option.short,
}));

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Please try again.";
}

/** A section card in the fleet / enquiry style: 16px title, quiet description, 20px inset. */
function Panel({
  title,
  description,
  actions,
  children,
  bodyClassName = "p-5",
  className,
}: {
  title?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  bodyClassName?: string;
  className?: string;
}) {
  return (
    <section className={cn("enq-card overflow-hidden", className)}>
      {title || actions ? (
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ink-800 px-5 py-4">
          <div className="min-w-0">
            {title ? <h2 className="text-[16px] font-semibold text-white 2xl:text-[17px]">{title}</h2> : null}
            {description ? (
              <p className="mt-0.5 text-[14px] text-slate-500 2xl:text-[15px]">{description}</p>
            ) : null}
          </div>
          {actions ? <div className="flex items-center gap-2">{actions}</div> : null}
        </div>
      ) : null}
      <div className={bodyClassName}>{children}</div>
    </section>
  );
}

/** The segmented switch used on the enquiry list and fleet schedule. */
function Segmented<T extends string>({
  value,
  onChange,
  options,
  label,
}: {
  value: T;
  onChange: (value: T) => void;
  options: readonly { value: T; label: string }[];
  label: string;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className="inline-flex max-w-full items-center gap-0.5 overflow-x-auto rounded-lg border border-ink-800 bg-ink-950 p-0.5"
    >
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={value === option.value}
          onClick={() => onChange(option.value)}
          className={cn(
            "shrink-0 rounded-md px-2.5 py-1 text-[14px] whitespace-nowrap transition-colors duration-150",
            value === option.value
              ? "bg-ink-900 font-medium text-white shadow-[0_1px_2px_rgba(16,24,40,0.08)] ring-1 ring-ink-800"
              : "text-slate-600 hover:text-white",
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

const ROW_LINK = "font-semibold text-white hover:underline";
const LINK = "font-medium text-accent-400 transition-colors hover:text-accent-500";
// History table cells: the fleet list's rhythm, outer columns on the 20px inset.
const CELL = "py-4 first:pl-5 last:pr-5 2xl:py-[18px]";

function InfoTip({ label, text }: { label: string; text: string }) {
  return (
    <span className="group relative inline-flex shrink-0">
      <button
        type="button"
        aria-label={`What "${label}" means: ${text}`}
        className="inline-flex size-4 items-center justify-center rounded-full text-slate-500 transition-colors hover:text-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-500"
      >
        <Info className="size-3" aria-hidden />
      </button>
      <span
        role="tooltip"
        aria-hidden="true"
        className="pointer-events-none absolute right-0 top-5 z-30 w-64 rounded-md border border-ink-700 bg-ink-900 px-3 py-2 text-[14px] leading-5 text-slate-700 opacity-0 shadow-lg transition-opacity group-focus-within:opacity-100 group-hover:opacity-100"
      >
        {text}
      </span>
    </span>
  );
}

function deltaAmount(value: number, format: KpiFormat): string {
  const absolute = Math.abs(value);
  switch (format) {
    case "percent":
      return `${absolute.toFixed(1)} pts`;
    case "money":
      return formatMoney(absolute);
    case "hours":
      return formatDuration(absolute);
    case "count":
      return formatNumber(absolute);
    default:
      return formatNumber(absolute);
  }
}

function MetricDelta({
  metric,
  format,
  better,
}: {
  metric: VendorMetricValue;
  format: KpiFormat;
  better: "higher" | "lower";
}) {
  if (metric.value === null) {
    return <span className="text-slate-500">No data in this period</span>;
  }
  if (metric.delta === null) {
    return <span className="text-slate-500">No previous period data</span>;
  }
  if (metric.delta === 0) {
    return <span className="text-slate-500">No change vs previous period</span>;
  }
  const improved = better === "higher" ? metric.delta > 0 : metric.delta < 0;
  const Icon = metric.delta > 0 ? ArrowUpRight : ArrowDownRight;
  return (
    <span className="inline-flex flex-wrap items-center gap-1 text-slate-600">
      <Icon className="size-3.5" aria-hidden />
      <span className="font-medium tabular-nums">{deltaAmount(metric.delta, format)}</span>
      <span className="text-slate-500">vs previous period</span>
      <span className="sr-only">{improved ? "improved" : "worsened"}</span>
    </span>
  );
}

function KpiCard({
  label,
  definition,
  metric,
  format,
  better,
  hero,
}: {
  label: string;
  definition: string;
  metric: VendorMetricValue;
  format: KpiFormat;
  better: "higher" | "lower";
  hero?: boolean;
}) {
  return (
    <div
      className={cn(
        "enq-card flex min-w-0 flex-col px-4 py-3.5",
        hero ? "sm:col-span-2 lg:col-span-6" : "lg:col-span-2",
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <p className="text-[13px] text-slate-500 2xl:text-[14px]">{label}</p>
        <InfoTip label={label} text={definition} />
      </div>
      <p
        className={cn(
          "mt-2 leading-none font-semibold tracking-tight text-white tabular-nums",
          hero ? "text-[32px]" : "text-[24px]",
        )}
      >
        {formatMetric(metric.value, format)}
      </p>
      <div className="mt-auto min-h-[18px] pt-2 text-[13px] leading-5">
        <MetricDelta metric={metric} format={format} better={better} />
      </div>
    </div>
  );
}

function tooltipStyle(theme: Theme) {
  const colors = chartColors(theme);
  return {
    background: theme === "light" ? "#ffffff" : "#1c1d20",
    border: `1px solid ${colors.grid}`,
    borderRadius: 8,
    color: colors.tickStrong,
    fontSize: 13,
  } as const;
}

function LoadError({
  title,
  error,
  onRetry,
}: {
  title: string;
  error: unknown;
  onRetry: () => void;
}) {
  return (
    <Alert title={title}>
      <p>{errorMessage(error)}</p>
      <button
        type="button"
        onClick={onRetry}
        className="mt-2 inline-flex items-center gap-1 font-medium text-accent-400 hover:text-accent-500"
      >
        <RefreshCw className="size-3.5" aria-hidden />
        Retry
      </button>
    </Alert>
  );
}

function ValueWonChart({
  summary,
  granularity,
  onGranularity,
}: {
  summary: VendorAnalyticsSummary;
  granularity: VendorAnalyticsGranularity;
  onGranularity: (value: VendorAnalyticsGranularity) => void;
}) {
  const { theme } = useTheme();
  const colors = chartColors(theme);
  const data = summary.monthly.map((row) => ({
    label: formatBucket(row.bucket, granularity),
    value: row.value,
    count: row.count,
  }));
  const hasValue = data.some((row) => row.count > 0 || row.value > 0);

  return (
    <Panel
      title="Value won over time"
      description="Awarded quotation value, grouped by the period you choose."
      actions={
        <Segmented
          value={granularity}
          onChange={onGranularity}
          label="Value won grouping"
          options={[
            { value: "week", label: "Weekly" },
            { value: "month", label: "Monthly" },
          ]}
        />
      }
    >
      {hasValue ? (
        <div className="h-[280px]" role="img" aria-label="Awarded value over time">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
              <CartesianGrid vertical={false} stroke={colors.grid} />
              <XAxis
                dataKey="label"
                tick={{ fill: colors.tick, fontSize: 12 }}
                tickLine={false}
                axisLine={{ stroke: colors.axis }}
                minTickGap={16}
              />
              <YAxis
                width={64}
                tick={{ fill: colors.tick, fontSize: 12 }}
                tickLine={false}
                axisLine={false}
                tickFormatter={(value) => formatCompactMoney(Number(value))}
              />
              <Tooltip
                cursor={{ fill: colors.cursor }}
                contentStyle={tooltipStyle(theme)}
                labelStyle={{ color: colors.tickStrong }}
                formatter={(value, _name, item) => {
                  const count =
                    (item?.payload as { count?: number } | undefined)?.count ?? 0;
                  return [
                    `${formatMoney(Number(value))} · ${formatNumber(count)} awarded`,
                    "Value won",
                  ];
                }}
              />
              <Bar
                dataKey="value"
                fill={BRAND}
                radius={[4, 4, 0, 0]}
                maxBarSize={42}
                isAnimationActive={false}
              />
            </BarChart>
          </ResponsiveContainer>
        </div>
      ) : (
        <EmptyState
          title="No awards in this period"
          description="Try a wider date range. Value won appears here as soon as one of your quotes is awarded."
          className="py-10"
        />
      )}
    </Panel>
  );
}

function OutcomePanel({ summary }: { summary: VendorAnalyticsSummary }) {
  const { theme } = useTheme();
  const total = summary.outcomes.reduce((sum, row) => sum + row.count, 0);
  const data = summary.outcomes.filter((row) => row.count > 0);

  return (
    <Panel
      title="Outcome"
      description={`${formatNumber(summary.counts.invited)} RFQs received in this period.`}
    >
      {total === 0 ? (
        <EmptyState title="No RFQs in this period" className="py-10" />
      ) : (
        <div className="grid gap-4 sm:grid-cols-[190px_minmax(0,1fr)] sm:items-center">
          <div className="relative h-[190px]" role="img" aria-label="RFQ outcomes">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie
                  data={data}
                  dataKey="count"
                  nameKey="label"
                  cx="50%"
                  cy="50%"
                  innerRadius={50}
                  outerRadius={76}
                  paddingAngle={2}
                  isAnimationActive={false}
                >
                  {data.map((row) => (
                    <ChartCell
                      key={row.key}
                      fill={OUTCOME_COLORS[row.key]}
                      stroke="transparent"
                    />
                  ))}
                </Pie>
                <Tooltip
                  contentStyle={tooltipStyle(theme)}
                  formatter={(value, name) => [
                    formatNumber(Number(value)),
                    String(name ?? ""),
                  ]}
                />
              </PieChart>
            </ResponsiveContainer>
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
              <span className="text-[24px] font-semibold text-white tabular-nums">
                {formatNumber(total)}
              </span>
              <span className="text-[13px] text-slate-500">RFQs</span>
            </div>
          </div>
          <ul className="space-y-2">
            {summary.outcomes.map((row) => (
              <li key={row.key} className="flex items-center justify-between gap-3 text-[15px]">
                <span className="flex min-w-0 items-center gap-2 text-slate-600">
                  <span
                    className="size-2.5 shrink-0 rounded-full"
                    style={{ background: OUTCOME_COLORS[row.key] }}
                    aria-hidden
                  />
                  {row.label}
                </span>
                <span className="font-semibold text-white tabular-nums">
                  {formatNumber(row.count)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Panel>
  );
}

function CategoryPanel({ summary }: { summary: VendorAnalyticsSummary }) {
  const { theme } = useTheme();
  const colors = chartColors(theme);
  const rows = useMemo(
    () =>
      summary.categories
        .filter((row) => row.winRate !== null && row.quoted > 0)
        .sort((a, b) => (b.winRate ?? 0) - (a.winRate ?? 0)),
    [summary.categories],
  );

  return (
    <Panel
      title="Win rate by category"
      description="Awarded RFQs divided by quoted RFQs, for each crane category."
    >
      {rows.length === 0 ? (
        <EmptyState
          title="No quoted categories yet"
          description="Categories appear once you have quoted at least one RFQ in them."
          className="py-10"
        />
      ) : (
        <div
          role="img"
          aria-label="Win rate by category"
          style={{ height: Math.max(190, rows.length * 38) }}
        >
          <ResponsiveContainer width="100%" height="100%">
            <BarChart
              data={rows}
              layout="vertical"
              margin={{ top: 4, right: 38, bottom: 4, left: 4 }}
            >
              <CartesianGrid horizontal={false} stroke={colors.grid} />
              <XAxis
                type="number"
                domain={[0, 100]}
                tickFormatter={(value) => `${value}%`}
                tick={{ fill: colors.tick, fontSize: 12 }}
                tickLine={false}
                axisLine={{ stroke: colors.axis }}
              />
              <YAxis
                type="category"
                dataKey="name"
                width={118}
                tick={{ fill: colors.tickStrong, fontSize: 12 }}
                tickLine={false}
                axisLine={false}
              />
              <Tooltip
                cursor={{ fill: colors.cursor }}
                contentStyle={tooltipStyle(theme)}
                formatter={(value, _name, item) => {
                  const row = item?.payload as
                    | { awarded?: number; quoted?: number }
                    | undefined;
                  return [
                    `${formatPercent(Number(value))} · ${formatNumber(row?.awarded ?? 0)} of ${formatNumber(row?.quoted ?? 0)} awarded`,
                    "Win rate",
                  ];
                }}
              />
              <Bar
                dataKey="winRate"
                fill={BRAND}
                radius={[0, 4, 4, 0]}
                barSize={14}
                isAnimationActive={false}
              />
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}
    </Panel>
  );
}

function NegotiationPanel({ summary }: { summary: VendorAnalyticsSummary }) {
  const negotiation = summary.negotiation;
  return (
    <Panel
      title="Negotiation"
      description="Counts only: how often SML countered, how far the price moved, and whether you accepted."
    >
      <dl className="grid gap-4 sm:grid-cols-3">
        <div>
          <dt className="enq-label">
            Quotes countered
          </dt>
          <dd className="mt-1.5 text-[24px] leading-none font-semibold text-white tabular-nums">
            {formatNumber(negotiation.counteredThreads)}
          </dd>
          <p className="mt-1.5 text-[13px] text-slate-500 2xl:text-[14px]">
            of {formatNumber(negotiation.quotedThreads)} quoted
            {negotiation.counterRate !== null
              ? ` · ${formatPercent(negotiation.counterRate)}`
              : ""}
          </p>
        </div>
        <div>
          <dt className="enq-label">
            Average price drop
          </dt>
          <dd className="mt-1.5 text-[24px] leading-none font-semibold text-white tabular-nums">
            {formatPercent(negotiation.avgReductionPct)}
          </dd>
          <p className="mt-1.5 text-[13px] text-slate-500 2xl:text-[14px]">Across countered quotes</p>
        </div>
        <div>
          <dt className="enq-label">
            Counters accepted
          </dt>
          <dd className="mt-1.5 text-[24px] leading-none font-semibold text-white tabular-nums">
            {formatNumber(negotiation.acceptedCounters)}
          </dd>
          <p className="mt-1.5 text-[13px] text-slate-500 2xl:text-[14px]">
            {negotiation.counterAcceptanceRate !== null
              ? `${formatPercent(negotiation.counterAcceptanceRate)} of counters`
              : "No counters to accept"}
          </p>
        </div>
      </dl>
    </Panel>
  );
}

function AttentionRow({ item }: { item: VendorAttentionItem }) {
  const overdue = item.hoursLeft < 0;
  const urgent = !overdue && item.hoursLeft < 24;
  const Icon = item.kind === "COUNTER" ? MessageSquare : Clock;

  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-2 py-3 first:pt-0 last:pb-0">
      <span
        className={cn(
          "flex size-8 shrink-0 items-center justify-center rounded-full border",
          item.kind === "COUNTER"
            ? "border-amber-200 bg-amber-50 text-amber-700"
            : "border-ink-800 bg-ink-900 text-slate-500",
        )}
      >
        <Icon className="size-4" aria-hidden />
      </span>
      <div className="min-w-0 flex-1">
        <Link
          to="/app/rfqs/$rfqId"
          params={{ rfqId: item.rfqId }}
          search={{ thread: item.threadId }}
          className={ROW_LINK}
        >
          {item.rfqNumber}
        </Link>
        <p className="truncate text-[13px] text-slate-500">
          {item.craneTypeName} · {item.siteLocation}
        </p>
      </div>
      <Badge tone={item.kind === "COUNTER" ? "amber" : "neutral"}>
        {item.kind === "COUNTER" ? "Counter" : "Quote"}
      </Badge>
      {item.kind === "COUNTER" ? (
        <span className="text-[13px] text-slate-500">
          Round {item.roundsUsed} of {item.roundsMax}
        </span>
      ) : null}
      <span
        className={cn(
          "min-w-[112px] text-right text-[13px] font-medium tabular-nums",
          overdue ? "text-red-600" : urgent ? "text-amber-600" : "text-slate-500",
        )}
      >
        {formatCountdown(item.hoursLeft)}
      </span>
      <Link
        to="/app/rfqs/$rfqId"
        params={{ rfqId: item.rfqId }}
        search={{ thread: item.threadId }}
        aria-label={`Open ${item.rfqNumber}`}
        className="text-slate-500 transition-colors hover:text-accent-400"
      >
        <ArrowRight className="size-4" aria-hidden />
      </Link>
    </li>
  );
}

function SortHeader({
  label,
  column,
  sort,
  direction,
  onSort,
  align = "left",
}: {
  label: string;
  column: VendorHistorySort;
  sort: VendorHistorySort;
  direction: "asc" | "desc";
  onSort: (column: VendorHistorySort) => void;
  align?: "left" | "right";
}) {
  const active = sort === column;
  const Icon = active ? (direction === "asc" ? ArrowUp : ArrowDown) : ArrowUpDown;
  return (
    <TH
      align={align}
      ariaSort={active ? (direction === "asc" ? "ascending" : "descending") : "none"}
      className="tracking-[0.06em] first:pl-5 last:pr-5 2xl:text-[14px]"
    >
      <button
        type="button"
        onClick={() => onSort(column)}
        className={cn(
          "inline-flex items-center gap-1 uppercase transition-colors hover:text-white",
          active && "text-white",
        )}
      >
        {label}
        <Icon className={cn("size-3", !active && "opacity-60")} aria-hidden />
      </button>
    </TH>
  );
}

function HistoryTable({
  data,
  loading,
  error,
  search,
  onSearch,
  sort,
  direction,
  onSort,
  page,
  onPage,
  onRetry,
}: {
  data: VendorAnalyticsHistory | undefined;
  loading: boolean;
  error: unknown;
  search: string;
  onSearch: (value: string) => void;
  sort: VendorHistorySort;
  direction: "asc" | "desc";
  onSort: (column: VendorHistorySort) => void;
  page: number;
  onPage: (page: number) => void;
  onRetry: () => void;
}) {
  const rows: VendorHistoryRow[] = data?.rows ?? [];
  const total = data?.total ?? 0;
  const totalPages = data?.totalPages ?? 0;
  const first = total === 0 ? 0 : (page - 1) * (data?.pageSize ?? 20) + 1;
  const last = Math.min(page * (data?.pageSize ?? 20), total);

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ink-800 px-5 py-3">
        <SearchInput
          value={search}
          onChange={onSearch}
          placeholder="Search RFQ, category or site"
          label="Search RFQ history"
          className="w-full sm:w-[320px]"
        />
        <p className="text-[13px] text-slate-500" role="status">
          {loading ? "Loading RFQs…" : `${formatNumber(total)} RFQs`}
        </p>
      </div>

      <Table className="text-[15px] 2xl:text-[16px]">
        <thead>
          <tr className="bg-ink-950">
            <SortHeader
              label="RFQ"
              column="rfqNumber"
              sort={sort}
              direction={direction}
              onSort={onSort}
            />
            <SortHeader
              label="Date"
              column="invitedAt"
              sort={sort}
              direction={direction}
              onSort={onSort}
            />
            <SortHeader
              label="My quote"
              column="quotedValue"
              sort={sort}
              direction={direction}
              onSort={onSort}
              align="right"
            />
            <SortHeader
              label="Awarded"
              column="awardedValue"
              sort={sort}
              direction={direction}
              onSort={onSort}
              align="right"
            />
            <SortHeader
              label="Outcome"
              column="outcome"
              sort={sort}
              direction={direction}
              onSort={onSort}
            />
            <SortHeader
              label="Response time"
              column="tatHours"
              sort={sort}
              direction={direction}
              onSort={onSort}
              align="right"
            />
          </tr>
        </thead>
        <TBody>
          {loading ? (
            <TableEmpty>
              <Skeleton className="mx-auto h-5 w-full max-w-xl" />
            </TableEmpty>
          ) : error ? (
            <TableEmpty>
              <div className="py-2 text-center">
                <p className="text-[15px] text-slate-600">The RFQ history could not be loaded.</p>
                <button
                  type="button"
                  onClick={onRetry}
                  className={cn(LINK, "mt-2 inline-flex items-center gap-1 text-[14px]")}
                >
                  <RefreshCw className="size-3.5" aria-hidden />
                  Retry
                </button>
              </div>
            </TableEmpty>
          ) : rows.length === 0 ? (
            <TableEmpty>
              <EmptyState
                title="No RFQs match"
                description="Try a wider date range or clear the search."
                className="py-4"
              />
            </TableEmpty>
          ) : (
            rows.map((row) => (
              <tr key={row.rfqId} className="fiori-row">
                <TD className={CELL}>
                  <Link
                    to="/app/rfqs/$rfqId"
                    params={{ rfqId: row.rfqId }}
                    className={ROW_LINK}
                  >
                    {row.rfqNumber}
                  </Link>
                  <p className="text-[13px] text-slate-500 2xl:text-[14px]">
                    {row.craneTypeName} · {row.siteLocation}
                  </p>
                </TD>
                <TD className={cn(CELL, "whitespace-nowrap text-slate-600")}>
                  {formatDay(row.invitedAt.slice(0, 10))}
                </TD>
                <TD align="right" className={cn(CELL, "tabular-nums")}>
                  {formatMoney(row.quotedValue)}
                </TD>
                <TD align="right" className={cn(CELL, "tabular-nums")}>
                  {formatMoney(row.awardedValue)}
                </TD>
                <TD className={CELL}>
                  <Badge tone={outcomeTone(row.outcome)}>
                    {row.outcome === "MISSED" ? "No response" : row.outcome.toLowerCase()}
                  </Badge>
                </TD>
                <TD align="right" className={cn(CELL, "tabular-nums text-slate-600")}>
                  {formatDuration(row.tatHours)}
                </TD>
              </tr>
            ))
          )}
        </TBody>
      </Table>

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-ink-800 px-5 py-3">
        <p className="text-[13px] text-slate-500">
          {total === 0 ? "No RFQs" : `Showing ${formatNumber(first)}–${formatNumber(last)} of ${formatNumber(total)}`}
        </p>
        <div className="flex items-center gap-2">
          <button
            type="button"
            className="btn-secondary px-3 py-1.5 text-[13px]"
            disabled={page <= 1 || loading}
            onClick={() => onPage(page - 1)}
          >
            Previous
          </button>
          <span className="text-[13px] text-slate-500 tabular-nums">
            Page {formatNumber(page)} of {formatNumber(Math.max(totalPages, 1))}
          </span>
          <button
            type="button"
            className="btn-secondary px-3 py-1.5 text-[13px]"
            disabled={totalPages === 0 || page >= totalPages || loading}
            onClick={() => onPage(page + 1)}
          >
            Next
          </button>
        </div>
      </div>
    </div>
  );
}

function SummarySkeleton() {
  return (
    <div aria-hidden>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-12">
        <Skeleton className="h-[124px] sm:col-span-2 lg:col-span-6" />
        <Skeleton className="h-[124px] lg:col-span-2" />
        <Skeleton className="h-[124px] lg:col-span-2" />
        <Skeleton className="h-[124px] lg:col-span-2" />
      </div>
      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <Skeleton className="h-[360px] lg:col-span-2" />
        <Skeleton className="h-[360px]" />
      </div>
      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <Skeleton className="h-[280px]" />
        <Skeleton className="h-[280px]" />
      </div>
      <Skeleton className="mt-4 h-[150px]" />
    </div>
  );
}

function AttentionSkeleton() {
  return (
    <div aria-hidden className="space-y-3">
      {Array.from({ length: 3 }).map((_, index) => (
        <div key={index} className="flex items-center gap-3">
          <Skeleton className="size-8 rounded-full" />
          <div className="flex-1 space-y-1.5">
            <Skeleton className="h-3.5 w-32" />
            <Skeleton className="h-3 w-52" />
          </div>
          <Skeleton className="h-4 w-20" />
        </div>
      ))}
    </div>
  );
}

export function VendorAnalyticsPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const routeSearch = useSearch({ strict: false }) as Record<string, unknown>;
  const state = parseVendorAnalyticsSearch(routeSearch);
  const range = resolveVendorAnalyticsPeriod(state);
  const filters = vendorAnalyticsFilters(state, range);

  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<VendorHistorySort>("invitedAt");
  const [direction, setDirection] = useState<"asc" | "desc">("desc");
  const [page, setPage] = useState(1);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  useEffect(() => {
    const desired = vendorAnalyticsSearchParams(state, range);
    const keys = ["period", "from", "to", "outcome", "granularity"] as const;
    if (keys.every((key) => (routeSearch[key] ?? "") === (desired[key] ?? ""))) return;
    void navigate({ to: "/app/vendor-analytics", search: desired, replace: true });
  }, [
    routeSearch,
    state.period,
    state.from,
    state.to,
    state.outcome,
    state.granularity,
    range.from,
    range.to,
    navigate,
  ]);

  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(searchInput.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    setPage(1);
  }, [filters.from, filters.to, filters.outcome, filters.granularity, search, sort, direction]);

  const summaryQuery = useQuery({
    queryKey: [
      "vendor-analytics",
      "summary",
      filters.from,
      filters.to,
      filters.outcome ?? "",
      filters.granularity,
    ],
    queryFn: () => loadVendorAnalyticsSummary(filters),
  });

  const attentionQuery = useQuery({
    queryKey: [
      "vendor-analytics",
      "attention",
      filters.from,
      filters.to,
      filters.outcome ?? "",
      filters.granularity,
    ],
    queryFn: () => loadVendorAnalyticsAttention(filters),
  });

  const historyQuery = useQuery({
    queryKey: [
      "vendor-analytics",
      "history",
      filters.from,
      filters.to,
      filters.outcome ?? "",
      search,
      sort,
      direction,
      page,
    ],
    queryFn: () =>
      loadVendorAnalyticsHistory({
        ...filters,
        search,
        sort,
        direction,
        page,
        pageSize: 20,
      }),
  });

  const summary = summaryQuery.data;
  const attention = attentionQuery.data;
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["vendor-analytics"] });
  };

  function apply(next: VendorAnalyticsSearchState, nextRange = range) {
    void navigate({
      to: "/app/vendor-analytics",
      search: vendorAnalyticsSearchParams(next, nextRange),
      replace: true,
    });
  }

  function setPeriod(period: VendorAnalyticsSearchState["period"]) {
    const next = { ...state, period };
    if (period !== "custom") {
      apply(next, resolveVendorAnalyticsPeriod({ ...next, from: null, to: null }));
      return;
    }
    apply(next, resolveVendorAnalyticsPeriod(next));
  }

  function setCustomDate(field: "from" | "to", value: string) {
    const next = { ...state, period: "custom" as const, [field]: value || null };
    apply(next, resolveVendorAnalyticsPeriod(next));
  }

  function setOutcome(value: string) {
    const next = {
      ...state,
      outcome: (value || "") as VendorOutcomeFilter | "",
    };
    apply(next);
  }

  function setGranularity(value: VendorAnalyticsGranularity) {
    apply({ ...state, granularity: value });
  }

  function resetFilters() {
    const next = { ...state, period: "30d" as const, outcome: "" as const };
    apply(next, resolveVendorAnalyticsPeriod(next));
  }

  function onSort(column: VendorHistorySort) {
    if (column === sort) {
      setDirection((current) => (current === "asc" ? "desc" : "asc"));
      return;
    }
    setSort(column);
    setDirection("desc");
  }

  async function exportHistory() {
    setExporting(true);
    setExportError(null);
    try {
      const rows: VendorHistoryRow[] = [];
      let nextPage = 1;
      let totalPages = 1;
      do {
        const data = await loadVendorAnalyticsHistory({
          ...filters,
          search,
          sort,
          direction,
          page: nextPage,
          pageSize: 100,
        });
        rows.push(...data.rows);
        totalPages = data.totalPages;
        nextPage += 1;
      } while (nextPage <= totalPages);
      downloadVendorHistoryCsv(rows);
    } catch (error) {
      setExportError(errorMessage(error));
    } finally {
      setExporting(false);
    }
  }

  const headerMeta = (
    <span className="text-[14px] text-slate-500 tabular-nums">
      {formatRange(range.from, range.to)}
      {summary
        ? ` · ${formatNumber(summary.counts.invited)} received · ${formatNumber(summary.counts.quoted)} quoted · ${formatNumber(summary.counts.awarded)} awarded`
        : ""}
    </span>
  );

  const kpis = summary
    ? [
        {
          id: "value",
          label: "Total value won",
          definition:
            "The sum of awarded quotation values for RFQs awarded to you in this period.",
          metric: summary.kpis.awardedValue,
          format: "money" as KpiFormat,
          better: "higher" as const,
          hero: true,
        },
        {
          id: "win-rate",
          label: "Win rate",
          definition: "RFQs awarded to you divided by RFQs you quoted in this period.",
          metric: summary.kpis.winRate,
          format: "percent" as KpiFormat,
          better: "higher" as const,
        },
        {
          id: "response",
          label: "Avg response time",
          definition:
            "Average time from receiving an RFQ to sending your first quote. Lower is faster.",
          metric: summary.kpis.avgResponseHours,
          format: "hours" as KpiFormat,
          better: "lower" as const,
        },
        {
          id: "pending",
          label: "Pending action",
          definition:
            "RFQs awaiting your quote plus counters awaiting your reply, in this period.",
          metric: summary.kpis.pendingAction,
          format: "count" as KpiFormat,
          better: "lower" as const,
        },
      ]
    : [];

  return (
    <VendorPage>
      <div className="mb-4 flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          <PageBackButton className="mb-1 text-slate-500 hover:text-white" />
          <h1 className="enq-serif text-[28px] leading-tight font-medium tracking-tight text-white 2xl:text-[32px]">
            Analytics
          </h1>
          <p className="mt-1 text-[15px] text-slate-500">How your RFQs, quotes and awards are performing.</p>
        </div>
        <button
          type="button"
          onClick={refresh}
          className="btn-secondary !h-9 !px-3 !py-0 !text-[14px] transition-[color,background-color,transform] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97]"
          aria-label="Refresh analytics"
          disabled={summaryQuery.isFetching}
        >
          <RefreshCw className={cn("size-4", summaryQuery.isFetching && "animate-spin")} aria-hidden />
          Refresh
        </button>
      </div>

      {/* One toolbar, as on My fleet: the period, the outcome, then what it covers. */}
      <section
        className="enq-card mb-4 flex flex-wrap items-center gap-2 px-4 py-3"
        aria-label="Analytics filters"
      >
        <Segmented value={state.period} onChange={setPeriod} label="Date range" options={DATE_PRESETS} />
        <select
          value={state.outcome}
          onChange={(event) => setOutcome(event.target.value)}
          aria-label="Outcome"
          className="field-input h-9 w-auto py-0 text-[14px]"
        >
          <option value="">All outcomes</option>
          {VENDOR_OUTCOMES.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        {state.period === "custom" ? (
          <div className="flex items-center gap-1.5">
            <input
              type="date"
              value={range.from ?? ""}
              onChange={(event) => setCustomDate("from", event.target.value)}
              aria-label="From"
              className="field-input h-9 w-auto py-0 text-[14px]"
            />
            <span className="text-[14px] text-slate-500">to</span>
            <input
              type="date"
              value={range.to ?? ""}
              onChange={(event) => setCustomDate("to", event.target.value)}
              aria-label="To"
              className="field-input h-9 w-auto py-0 text-[14px]"
            />
          </div>
        ) : null}
        {state.outcome || state.period !== "30d" ? (
          <button
            type="button"
            onClick={resetFilters}
            className="rounded-md px-2 py-1 text-[14px] font-medium text-accent-400 transition-colors hover:text-white"
          >
            Reset filters
          </button>
        ) : null}
        <div className="ml-auto">{headerMeta}</div>
      </section>

      {summaryQuery.isError ? (
        <div>
          <LoadError
            title="Your analytics could not be loaded."
            error={summaryQuery.error}
            onRetry={refresh}
          />
        </div>
      ) : summaryQuery.isLoading || !summary ? (
        <SummarySkeleton />
      ) : summary.counts.invited === 0 ? (
        <Panel>
          <EmptyState
            title="No RFQs in this period"
            description="Try a wider date range. Analytics appear here once SML sends you an RFQ."
            className="py-16"
          />
        </Panel>
      ) : (
        <>
          <section
            className="grid gap-3 sm:grid-cols-2 lg:grid-cols-12"
            aria-label="Key metrics"
          >
            {kpis.map((kpi) => (
              <KpiCard
                key={kpi.id}
                label={kpi.label}
                definition={kpi.definition}
                metric={kpi.metric}
                format={kpi.format}
                better={kpi.better}
                hero={kpi.hero}
              />
            ))}
          </section>

          <div className="mt-4">
            <ValueWonChart
              summary={summary}
              granularity={state.granularity}
              onGranularity={setGranularity}
            />
          </div>

          <div className="mt-4 grid gap-4 lg:grid-cols-2">
            <OutcomePanel summary={summary} />
            <CategoryPanel summary={summary} />
          </div>

          <div className="mt-4">
            <NegotiationPanel summary={summary} />
          </div>
        </>
      )}

      <Panel
        className="mt-4"
        title="Needs attention"
        description="Open RFQs waiting for your quote, and counters waiting for your reply."
        actions={
          <Link
            to="/app/rfqs"
            className="text-[13px] font-medium text-accent-400 hover:text-accent-500"
          >
            Open my RFQs
          </Link>
        }
      >
        {attentionQuery.isError ? (
          <LoadError
            title="The attention list could not be loaded."
            error={attentionQuery.error}
            onRetry={refresh}
          />
        ) : attentionQuery.isLoading || !attention ? (
          <AttentionSkeleton />
        ) : attention.items.length === 0 ? (
          <EmptyState
            title="Nothing needs your attention"
            description="No open RFQs or counters are waiting on you in this period."
            className="py-8"
          />
        ) : (
          <ul className="divide-y divide-ink-800">
            {attention.items.map((item) => (
              <AttentionRow key={item.threadId} item={item} />
            ))}
          </ul>
        )}
      </Panel>

      <Panel
        className="mt-4"
        title="RFQ history"
        description="Every RFQ sent to you in the period, with your quote and the outcome."
        bodyClassName=""
        actions={
          <button
            type="button"
            className="btn-secondary !px-3 !py-1.5 !text-[14px]"
            onClick={() => void exportHistory()}
            disabled={exporting || !historyQuery.data?.rows.length}
          >
            <Download className="size-3.5" aria-hidden />
            {exporting ? "Preparing…" : "Export CSV"}
          </button>
        }
      >
        {exportError ? (
          <div className="border-b border-ink-800 px-5 py-3">
            <Alert title="The history could not be exported.">{exportError}</Alert>
          </div>
        ) : null}
        <HistoryTable
          data={historyQuery.data}
          loading={historyQuery.isLoading}
          error={historyQuery.error}
          search={searchInput}
          onSearch={setSearchInput}
          sort={sort}
          direction={direction}
          onSort={onSort}
          page={page}
          onPage={setPage}
          onRetry={refresh}
        />
      </Panel>
    </VendorPage>
  );
}
