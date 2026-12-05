import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { ComponentType, ReactNode } from "react";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  BadgeCheck,
  BarChart3,
  Calendar,
  Check,
  ChevronDown,
  ChevronLeft,
  Clock,
  Download,
  IndianRupee,
  Percent,
  RefreshCw,
  Send,
  Table2,
  X,
} from "lucide-react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Alert } from "@/components/ui/alert";
import { PageBackButton } from "@/components/ui/page-back-button";
import { useAuth } from "@/lib/auth";
import { cn } from "@/lib/cn";
import { craneTypeLabel } from "@/lib/format";
import { enquiryPageClass } from "@/lib/enquiryLayout";
import { useTheme, type Theme } from "@/lib/theme";
import {
  ANALYTICS_GRANULARITIES,
  ANALYTICS_PERIODS,
  ANALYTICS_STATUSES,
  analyticsFilters,
  analyticsPreviousRange,
  analyticsSearchParams,
  downloadAnalyticsCsv,
  formatBucket,
  formatDuration,
  formatMoney,
  formatNumber,
  formatPercent,
  loadAnalyticsConversion,
  loadAnalyticsLost,
  loadAnalyticsNegotiation,
  loadAnalyticsSummary,
  loadAnalyticsTat,
  loadAnalyticsVendors,
  loadAnalyticsCoverage,
  parseAnalyticsSearch,
  resolveAnalyticsPeriod,
  type AnalyticsFilters,
  type AnalyticsCoverage,
  type AnalyticsGranularity,
  type AnalyticsSearchState,
  type FunnelStage,
} from "@/lib/analytics";
import { formatRange, isoDay } from "@/lib/reportView";

/**
 * Analytics.
 *
 * Neutral first, colour means something. Header, one filter bar, a KPI row
 * for the period, then a two-column grid of section cards and a full-width
 * table. Numbers are set in mono; every card subtitle states its scope.
 */

// ---------------------------------------------------------------------------
// tokens: chart colours by meaning (light / dark steps)
// ---------------------------------------------------------------------------

interface ChartTokens {
  primary: string; // volume, Open
  primaryDeep: string; // value by vendor, ageing, conversion line
  success: string; // Awarded slice, savings bars
  successLine: string; // Awarded trend
  warning: string; // lost reasons
  destructive: string; // TAT bars, Cancelled
  destructiveInk: string; // TAT figures
  neutral: string; // Draft
  grid: string;
  tick: string;
  label: string;
  surface: string;
  cursor: string;
}

function tokensFor(theme: Theme): ChartTokens {
  return theme === "light"
    ? {
        primary: "#4b4efc",
        primaryDeep: "#0408e7",
        success: "#23c55e",
        successLine: "#16a34a",
        warning: "#f59e0b",
        destructive: "#ef4444",
        destructiveInk: "#dc2020",
        neutral: "#9ca3af",
        grid: "#e5e7eb",
        tick: "#6b7280",
        label: "#1f2937",
        surface: "#ffffff",
        cursor: "#f3f4f6",
      }
    : {
        primary: "#7b7efd",
        primaryDeep: "#5f62fc",
        success: "#16a34a",
        successLine: "#22c55e",
        warning: "#f59e0b",
        destructive: "#ef4444",
        destructiveInk: "#f87171",
        neutral: "#71717a",
        grid: "#303030",
        tick: "#a1a1aa",
        label: "#e4e4e7",
        surface: "#18181b",
        cursor: "#27272a",
      };
}

const CARD = "min-w-0 rounded-2xl border border-ink-800 bg-ink-900 shadow-[0_1px_2px_rgba(16,24,40,0.04)]";
const CONTROL =
  "inline-flex h-9 items-center gap-2 rounded-lg border border-ink-800 bg-ink-900 px-3 text-[14px] font-medium shadow-[0_1px_2px_rgba(0,0,0,0.04)] 2xl:text-[15px] transition-colors hover:border-ink-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-500 disabled:opacity-50";
const OVERLINE = "text-[13px] 2xl:text-[14px] font-medium tracking-[0.06em] text-slate-500 uppercase";
const EYEBROW = "text-[13px] 2xl:text-[14px] font-medium tracking-[0.06em] text-slate-500 uppercase";
/** Figures use the page font with even-width digits, like the enquiry list. */
const MONO = "tabular-nums";

const PERIOD_GROUPS: Array<{ label: string; values: Array<AnalyticsSearchState["period"]> }> = [
  { label: "Weekly", values: ["7d"] },
  { label: "Monthly", values: ["30d"] },
  { label: "Longer", values: ["90d", "fy"] },
  { label: "Other", values: ["custom"] },
];

const STATUS_LABEL: Record<string, string> = {
  OPEN: "Open",
  AWARDED: "Awarded",
  DRAFT: "Draft",
  CANCELLED: "Cancelled",
};
/** Slice order keeps red and green apart; the 3° gap and legend carry identity too. */
const STATUS_ORDER = ["OPEN", "AWARDED", "DRAFT", "CANCELLED"];

// ---------------------------------------------------------------------------
// numbers
// ---------------------------------------------------------------------------

/** "66.67%": two decimals, trailing zeros dropped. */
function formatPercent2(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "—";
  return `${Number(value.toFixed(2))}%`;
}

function compactMoney(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 1e7) return `₹${(value / 1e7).toFixed(1).replace(/\.0$/, "")}Cr`;
  if (abs >= 1e5) return `₹${(value / 1e5).toFixed(1).replace(/\.0$/, "")}L`;
  if (abs >= 1e3) return `₹${(value / 1e3).toFixed(1).replace(/\.0$/, "")}K`;
  return `₹${Math.round(value)}`;
}

/** Day key of a bucket, robust to the database truncating in IST or UTC. */
function bucketKey(bucket: string): string {
  const time = Date.parse(bucket);
  if (Number.isNaN(time)) return bucket.slice(0, 10);
  return new Date(time + 12 * 3600 * 1000).toISOString().slice(0, 10);
}

function bucketKeys(from: string, to: string, granularity: AnalyticsGranularity): string[] {
  const cursor = new Date(`${from}T00:00:00Z`);
  const end = new Date(`${to}T00:00:00Z`);
  if (Number.isNaN(cursor.getTime()) || Number.isNaN(end.getTime())) return [];
  if (granularity === "week") cursor.setUTCDate(cursor.getUTCDate() - ((cursor.getUTCDay() + 6) % 7));
  if (granularity === "month") cursor.setUTCDate(1);
  const keys: string[] = [];
  let guard = 0;
  while (cursor <= end && guard < 800) {
    keys.push(cursor.toISOString().slice(0, 10));
    if (granularity === "day") cursor.setUTCDate(cursor.getUTCDate() + 1);
    else if (granularity === "week") cursor.setUTCDate(cursor.getUTCDate() + 7);
    else cursor.setUTCMonth(cursor.getUTCMonth() + 1);
    guard += 1;
  }
  return keys;
}

function truncate(text: string, budget: number): string {
  return text.length > budget ? `${text.slice(0, budget - 1)}…` : text;
}

// ---------------------------------------------------------------------------
// primitives
// ---------------------------------------------------------------------------

/**
 * Period-over-period change. The arrow carries the meaning, colour backs it.
 * `better` says which direction is good for this metric.
 */
function Delta({
  current,
  previous,
  better,
  kind = "pct",
}: {
  current: number | null | undefined;
  previous: number | null | undefined;
  better: "higher" | "lower";
  kind?: "pct" | "pts";
}) {
  const muted = cn(MONO, "text-[14px] 2xl:text-[15px] text-slate-600");
  // Nothing to compare against: show nothing rather than a dash.
  if (current === null || current === undefined || previous === null || previous === undefined) return null;
  if (current === 0 && previous === 0) return null;
  const diff = current - previous;
  if (Math.abs(diff) < 1e-9) return <span className={muted}>flat</span>;
  // From nothing to something has no meaningful percentage: show nothing.
  if (kind === "pct" && previous === 0) return null;
  const amount =
    kind === "pts" ? `${Math.abs(diff).toFixed(1)} pts` : `${Math.round(Math.abs(diff / previous) * 100)}%`;
  const up = diff > 0;
  const good = better === "higher" ? up : !up;
  const Arrow = up ? ArrowUp : ArrowDown;
  return (
    <span
      className={cn(MONO, "inline-flex items-center gap-1 text-[14px] 2xl:text-[15px]", good ? "text-emerald-600" : "text-red-500")}
      title={`${up ? "Up" : "Down"} ${amount} on the previous period`}
    >
      <Arrow className="size-3" aria-hidden />
      {amount}
    </span>
  );
}

type Tone = "neutral" | "info" | "good" | "warning" | "critical";

function toneStyle(tone: Tone, tokens: ChartTokens): { background: string; color: string } | undefined {
  switch (tone) {
    case "info":
      return { background: `${tokens.primary}1a`, color: tokens.primary };
    case "good":
      return { background: `${tokens.successLine}1a`, color: tokens.successLine };
    case "warning":
      return { background: `${tokens.warning}1f`, color: tokens.warning };
    case "critical":
      return { background: `${tokens.destructive}1a`, color: tokens.destructiveInk };
    default:
      return undefined;
  }
}

function KpiCard({
  icon: Icon,
  label,
  value,
  tone,
  tokens,
  footnote,
  delta,
  pulse,
  title,
}: {
  icon: ComponentType<{ className?: string }>;
  label: string;
  value: string;
  tone: Tone;
  tokens: ChartTokens;
  footnote?: string;
  delta?: ReactNode;
  pulse?: boolean;
  title?: string;
}) {
  return (
    <div className={cn(CARD, "relative p-4")} title={title}>
      {pulse ? <span className="glow-dot absolute top-3 right-3 size-2 rounded-full bg-red-500" aria-hidden /> : null}
      <span className="grid size-8 place-items-center rounded-lg bg-ink-850 text-slate-800" style={toneStyle(tone, tokens)}>
        <Icon className="size-4" aria-hidden />
      </span>
      <p
        className={cn(
          MONO,
          "mt-3 truncate text-[28px] leading-9 font-semibold tracking-tight text-white 2xl:text-[30px]",
        )}
      >
        {value}
      </p>
      <p className="truncate text-[15px] 2xl:text-[16px] leading-5 font-medium text-slate-700">{label}</p>
      <div className="mt-2 flex min-h-4 items-center gap-2">
        {delta}
        {footnote ? <span className="truncate text-[13px] 2xl:text-[14px] text-slate-600">{footnote}</span> : null}
      </div>
    </div>
  );
}

function SectionCard({
  title,
  subtitle,
  right,
  className,
  children,
}: {
  title: string;
  subtitle?: string;
  right?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section aria-label={title} className={cn(CARD, "flex flex-col gap-4 p-4 sm:p-5", className)}>
      <header className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h3 className="enq-serif text-[19px] leading-6 font-medium tracking-tight text-white 2xl:text-[20px]">{title}</h3>
          {subtitle ? <p className="mt-0.5 text-[14px] leading-5 text-slate-500 2xl:text-[15px]">{subtitle}</p> : null}
        </div>
        {right ? <div className="flex flex-wrap items-center gap-1.5">{right}</div> : null}
      </header>
      <div className="min-w-0">{children}</div>
    </section>
  );
}

function Chip({ label, active, onClick }: { label: string; active: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        "rounded-full border px-3 py-1.5 text-[14px] 2xl:text-[15px] font-medium whitespace-nowrap transition-colors",
        active ? "border-white bg-white text-ink-950" : "border-ink-800 bg-ink-850 text-slate-700 hover:text-white",
      )}
    >
      {label}
    </button>
  );
}

/** Flip a card between its chart and the exact values behind it. */
function ViewToggle({ table, onChange }: { table: boolean; onChange: (table: boolean) => void }) {
  const label = table ? "Show the chart" : "Show the numbers";
  return (
    <button
      type="button"
      onClick={() => onChange(!table)}
      aria-pressed={table}
      title={label}
      aria-label={label}
      className="grid size-8 place-items-center rounded-lg border border-ink-800 text-slate-600 transition-colors hover:border-ink-700 hover:text-white"
    >
      {table ? <BarChart3 className="size-3.5" aria-hidden /> : <Table2 className="size-3.5" aria-hidden />}
    </button>
  );
}

interface TableSpec {
  columns: string[];
  rows: string[][];
  /** Column index of the metric the table is about, set in the TAT ink. */
  emphasis?: number;
}

function DataTable({ spec, emphasisColor }: { spec: TableSpec; emphasisColor?: string }) {
  return (
    <div className="max-h-[260px] overflow-auto">
      <table className="w-full border-collapse text-[14px] 2xl:text-[15px]">
        <thead className="sticky top-0 bg-ink-900">
          <tr className="border-b border-ink-800">
            {spec.columns.map((column, index) => (
              <th
                key={column}
                scope="col"
                className={cn(
                  "py-2 pr-3 text-[13px] 2xl:text-[14px] font-medium tracking-wide whitespace-nowrap text-slate-600 uppercase last:pr-0",
                  index === 0 ? "text-left" : "text-right",
                )}
              >
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {spec.rows.length === 0 ? (
            <tr>
              <td colSpan={spec.columns.length} className="py-6 text-center text-slate-600">
                No rows in this period
              </td>
            </tr>
          ) : (
            spec.rows.map((row, rowIndex) => (
              <tr key={rowIndex} className="border-b border-ink-850 last:border-0">
                {row.map((cell, index) => (
                  <td
                    key={index}
                    className={cn(
                      "py-2 pr-3 whitespace-nowrap last:pr-0",
                      index === 0 ? "text-left text-slate-800" : cn(MONO, "text-right text-slate-700"),
                    )}
                    style={index === spec.emphasis && emphasisColor ? { color: emphasisColor } : undefined}
                  >
                    {cell}
                  </td>
                ))}
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}

function Empty({ text, height = 220 }: { text: string; height?: number }) {
  return (
    <div className="flex items-center justify-center text-center text-[14px] 2xl:text-[15px] text-slate-600" style={{ height }}>
      {text}
    </div>
  );
}

function Pending({ height = 220 }: { height?: number }) {
  return <div className="animate-pulse rounded-lg bg-ink-850" style={{ height }} aria-hidden />;
}

function ChartTooltipBox({ title, rows }: { title: string; rows: Array<{ label: string; value: string; color: string }> }) {
  return (
    <div className="rounded-lg border border-ink-800 bg-ink-900 px-3 py-2 text-[14px] 2xl:text-[15px] shadow-[0_1px_3px_rgba(0,0,0,0.06)]">
      <p className="mb-1 text-slate-600">{title}</p>
      {rows.map((row) => (
        <p key={row.label} className="flex items-center justify-between gap-4">
          <span className="inline-flex items-center gap-1.5 text-slate-800">
            <span className="size-2 rounded-full" style={{ background: row.color }} aria-hidden />
            {row.label}
          </span>
          <span className={cn(MONO, "font-semibold text-white")}>{row.value}</span>
        </p>
      ))}
    </div>
  );
}

function LegendDots({ items }: { items: Array<{ label: string; color: string; value?: string }> }) {
  return (
    <ul className={cn(MONO, "flex flex-wrap items-center gap-x-4 gap-y-1 text-[14px] 2xl:text-[15px] text-slate-800")}>
      {items.map((item) => (
        <li key={item.label} className="inline-flex items-center gap-1.5">
          <span className="size-2 rounded-full" style={{ background: item.color }} aria-hidden />
          {item.label}
          {item.value ? <span className="text-slate-600">{item.value}</span> : null}
        </li>
      ))}
    </ul>
  );
}

// ---------------------------------------------------------------------------
// charts
// ---------------------------------------------------------------------------

interface CategoryRow {
  name: string;
  value: number;
}

/** Horizontal bars: the default for any ranked category list. */
function HBarChart({
  data,
  color,
  tokens,
  format,
  axisFormat,
  reference,
  integer,
}: {
  data: CategoryRow[];
  color: string;
  tokens: ChartTokens;
  format: (value: number) => string;
  axisFormat?: (value: number) => string;
  reference?: { value: number; label: string };
  integer?: boolean;
}) {
  const height = Math.max(160, Math.min(10, data.length) * 26 + 40);
  return (
    <div style={{ height }}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} layout="vertical" margin={{ top: 4, right: 16, bottom: 0, left: 0 }}>
          <CartesianGrid horizontal={false} stroke={tokens.grid} strokeDasharray="3 3" />
          <XAxis
            type="number"
            tickLine={false}
            axisLine={false}
            tick={{ fill: tokens.tick, fontSize: 13, fontWeight: 500 }}
            tickFormatter={axisFormat}
            allowDecimals={!integer}
          />
          <YAxis
            type="category"
            dataKey="name"
            width={150}
            tickLine={false}
            axisLine={false}
            interval={0}
            tick={(props: { x?: number | string; y?: number | string; payload?: { value?: unknown } }) => {
              const full = String(props.payload?.value ?? "");
              return (
                <text x={Number(props.x)} y={Number(props.y)} dy={4} textAnchor="end" fill={tokens.label} fontSize={13} fontWeight={500}>
                  <title>{full}</title>
                  {truncate(full, 18)}
                </text>
              );
            }}
          />
          <Tooltip
            cursor={{ fill: tokens.cursor }}
            content={(props) => {
              const row = props.active ? (props.payload?.[0]?.payload as CategoryRow | undefined) : undefined;
              if (!row) return null;
              return <ChartTooltipBox title={row.name} rows={[{ label: "Value", value: format(row.value), color }]} />;
            }}
          />
          {reference ? (
            <ReferenceLine
              x={reference.value}
              stroke={tokens.tick}
              strokeDasharray="3 3"
              label={{ value: reference.label, position: "insideTopRight", fill: tokens.tick, fontSize: 12, fontWeight: 500 }}
            />
          ) : null}
          <Bar dataKey="value" fill={color} radius={[0, 4, 4, 0]} maxBarSize={16} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

interface TrendPoint {
  label: string;
  sent: number;
  awarded: number;
  rate: number | null;
}

function TrendChart({ data, tokens }: { data: TrendPoint[]; tokens: ChartTokens }) {
  const id = useId().replace(/:/g, "");
  return (
    <div style={{ height: 220 }}>
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: -12 }}>
          <defs>
            <linearGradient id={`sent-${id}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="5%" stopColor={tokens.primary} stopOpacity={0.25} />
              <stop offset="95%" stopColor={tokens.primary} stopOpacity={0} />
            </linearGradient>
            <linearGradient id={`awarded-${id}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="5%" stopColor={tokens.successLine} stopOpacity={0.25} />
              <stop offset="95%" stopColor={tokens.successLine} stopOpacity={0} />
            </linearGradient>
          </defs>
          <CartesianGrid vertical={false} stroke={tokens.grid} strokeDasharray="3 3" />
          <XAxis
            dataKey="label"
            tickLine={false}
            axisLine={false}
            tick={{ fill: tokens.tick, fontSize: 13, fontWeight: 500 }}
            minTickGap={24}
            interval="preserveStartEnd"
          />
          <YAxis tickLine={false} axisLine={false} tick={{ fill: tokens.tick, fontSize: 13, fontWeight: 500 }} allowDecimals={false} width={40} />
          <Tooltip
            cursor={{ stroke: tokens.tick, strokeDasharray: "3 3" }}
            content={(props) => {
              const point = props.active ? (props.payload?.[0]?.payload as TrendPoint | undefined) : undefined;
              if (!point) return null;
              return (
                <ChartTooltipBox
                  title={point.label}
                  rows={[
                    { label: "Sent", value: formatNumber(point.sent), color: tokens.primary },
                    { label: "Awarded", value: formatNumber(point.awarded), color: tokens.successLine },
                  ]}
                />
              );
            }}
          />
          <Area type="monotone" dataKey="sent" stroke={tokens.primary} strokeWidth={2} fill={`url(#sent-${id})`} />
          <Area type="monotone" dataKey="awarded" stroke={tokens.successLine} strokeWidth={2} fill={`url(#awarded-${id})`} />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

/**
 * The sourcing funnel: Created → Sent → Quoted → Awarded, each bar sized
 * against Created, with what fell out between steps. Negotiation is not a step
 * (an RFQ can be awarded on the first quote), so it is a note on Quoted.
 */
function SourcingFunnel({ stages, tokens }: { stages: FunnelStage[]; tokens: ChartTokens }) {
  const count = (key: string) => stages.find((stage) => stage.stage === key)?.count ?? 0;
  const created = count("created");
  const sent = count("sent");
  const quoted = count("quoted");
  const negotiated = count("negotiated");
  const awarded = count("awarded");
  if (created === 0) return <Empty text="No RFQs in scope" />;

  const steps: Array<{ label: string; value: number; color: string; drop?: string; note?: string }> = [
    { label: "Created", value: created, color: tokens.primary },
    {
      label: "Sent to vendors",
      value: sent,
      color: tokens.primary,
      drop: created - sent > 0 ? `${created - sent} not sent (draft or cancelled)` : undefined,
    },
    {
      label: "Quoted by a vendor",
      value: quoted,
      color: tokens.primaryDeep,
      drop: sent - quoted > 0 ? `${sent - quoted} with no vendor quote yet` : undefined,
      note: negotiated > 0 ? `${negotiated} went to negotiation` : undefined,
    },
    {
      label: "Awarded",
      value: awarded,
      color: tokens.successLine,
      drop: quoted - awarded > 0 ? `${quoted - awarded} quoted but not awarded` : undefined,
    },
  ];

  return (
    <ol className="space-y-1">
      {steps.map((step) => {
        const share = Math.round((step.value / created) * 100);
        return (
          <li key={step.label}>
            {step.drop ? (
              <p className="mb-1 flex items-center gap-1.5 pl-1 text-[13px] text-red-600 2xl:text-[14px]">
                <ArrowDown className="size-3" aria-hidden />
                {step.drop}
              </p>
            ) : null}
            <div className="flex items-center gap-3">
              <span className="w-[140px] shrink-0 truncate text-[14px] text-slate-700 2xl:w-[160px] 2xl:text-[15px]">
                {step.label}
              </span>
              <span className="relative h-7 min-w-0 flex-1 overflow-hidden rounded-md bg-ink-850">
                <span
                  className="absolute inset-y-0 left-0 rounded-md"
                  style={{ width: `${Math.max(step.value > 0 ? 2 : 0, share)}%`, background: step.color }}
                />
              </span>
              <span className={cn(MONO, "w-10 shrink-0 text-right text-[15px] font-semibold text-white 2xl:text-[16px]")}>
                {formatNumber(step.value)}
              </span>
              <span className={cn(MONO, "w-12 shrink-0 text-right text-[13px] text-slate-500 2xl:text-[14px]")}>
                {share}%
              </span>
            </div>
            {step.note ? (
              <p className="mt-1 pl-[152px] text-[13px] text-slate-500 2xl:pl-[172px] 2xl:text-[14px]">{step.note}</p>
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}

function DonutChart({
  data,
  tokens,
}: {
  data: Array<{ status: string; name: string; count: number; color: string }>;
  tokens: ChartTokens;
}) {
  const total = data.reduce((sum, row) => sum + row.count, 0);
  const share = (count: number) => (total ? Math.round((count / total) * 100) : 0);
  return (
    <div className="flex flex-col items-center gap-4 sm:flex-row">
      <div className="relative h-[220px] w-full sm:w-[220px] sm:shrink-0">
        <ResponsiveContainer width="100%" height="100%">
          <PieChart>
            <Tooltip
              content={(props) => {
                const row = props.active
                  ? (props.payload?.[0]?.payload as { name: string; count: number; color: string } | undefined)
                  : undefined;
                if (!row) return null;
                return (
                  <ChartTooltipBox
                    title={row.name}
                    rows={[{ label: "RFQs", value: `${formatNumber(row.count)} · ${share(row.count)}%`, color: row.color }]}
                  />
                );
              }}
            />
            <Pie
              data={data}
              dataKey="count"
              nameKey="name"
              innerRadius={55}
              outerRadius={85}
              paddingAngle={3}
              stroke={tokens.surface}
              strokeWidth={1}
            >
              {data.map((row) => (
                <Cell key={row.status} fill={row.color} />
              ))}
            </Pie>
          </PieChart>
        </ResponsiveContainer>
        <div className="pointer-events-none absolute inset-0 grid place-items-center text-center">
          <div>
            <p className={cn(MONO, "text-[24px] font-semibold text-white")}>{formatNumber(total)}</p>
            <p className="text-[13px] 2xl:text-[14px] text-slate-600">RFQs</p>
          </div>
        </div>
      </div>
      <ul className={cn(MONO, "w-full space-y-2 text-[14px] 2xl:text-[15px]")}>
        {data.map((row) => (
          <li key={row.status} className="flex items-center justify-between gap-3">
            <span className="inline-flex items-center gap-2 text-slate-800">
              <span className="size-2 rounded-full" style={{ background: row.color }} aria-hidden />
              {row.name}
            </span>
            <span className="text-slate-700">
              {formatNumber(row.count)}
              <span className="ml-2 text-slate-600">{share(row.count)}%</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

// ---------------------------------------------------------------------------
// filter bar controls
// ---------------------------------------------------------------------------

function usePopover() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!open) return;
    function onPointer(event: PointerEvent) {
      if (!ref.current?.contains(event.target as Node)) setOpen(false);
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
    }
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  return { open, setOpen, ref };
}

const POPOVER =
  "absolute top-full z-40 mt-1.5 rounded-xl border border-ink-800 bg-ink-900 shadow-[0_8px_24px_rgba(0,0,0,0.10),0_2px_6px_rgba(0,0,0,0.06)]";

/** One value or All. The API filters by a single id per dimension. */
function FilterSelect({
  label,
  allLabel,
  value,
  options,
  onChange,
}: {
  label: string;
  allLabel: string;
  value: string;
  options: Array<{ value: string; label: string }>;
  onChange: (value: string) => void;
}) {
  const { open, setOpen, ref } = usePopover();
  const selected = options.find((option) => option.value === value);
  return (
    <div ref={ref} className="relative min-w-0">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={`Filter by ${label.toLowerCase()}`}
        className={cn(
          CONTROL,
          "w-full justify-between sm:w-auto sm:max-w-[14rem]",
          open && "border-ink-700",
          value ? "text-white" : "text-slate-800",
        )}
      >
        <span className="truncate">{selected ? selected.label : value || allLabel}</span>
        <ChevronDown
          className={cn("size-3.5 shrink-0 text-slate-600 transition-transform duration-200", open && "rotate-180")}
          aria-hidden
        />
      </button>
      {open ? (
        <div role="listbox" aria-label={label} className={cn(POPOVER, "left-0 max-h-[280px] w-60 overflow-auto py-1")}>
          {[{ value: "", label: allLabel }, ...options].map((option, index) => {
            const active = option.value === value;
            return (
              <div key={option.value || "all"}>
                <button
                  type="button"
                  role="option"
                  aria-selected={active}
                  onClick={() => {
                    onChange(option.value);
                    setOpen(false);
                  }}
                  className={cn(
                    "flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-[14px] 2xl:text-[15px] transition-colors",
                    active ? "bg-ink-850 font-medium text-white" : "text-slate-800 hover:bg-ink-850",
                  )}
                >
                  <span className="truncate">{option.label}</span>
                  {active ? <Check className="size-3.5 shrink-0 text-accent-500" aria-hidden /> : null}
                </button>
                {index === 0 ? <div className="my-1 h-px bg-ink-800" /> : null}
              </div>
            );
          })}
          {options.length === 0 ? <p className="px-3 py-2 text-[14px] 2xl:text-[15px] text-slate-600">No options</p> : null}
        </div>
      ) : null}
    </div>
  );
}

function DateRangePicker({
  period,
  from,
  to,
  onPreset,
  onCustom,
}: {
  period: AnalyticsSearchState["period"];
  from: string;
  to: string;
  onPreset: (period: AnalyticsSearchState["period"]) => void;
  onCustom: (from: string, to: string) => void;
}) {
  const { open, setOpen, ref } = usePopover();
  const [custom, setCustom] = useState(false);
  const [draftFrom, setDraftFrom] = useState(from);
  const [draftTo, setDraftTo] = useState(to);
  const today = isoDay(new Date());
  const filled = Boolean(draftFrom && draftTo);
  const invalid = !filled || draftFrom > draftTo || draftTo > today;
  const label =
    period === "custom"
      ? formatRange(from, to)
      : (ANALYTICS_PERIODS.find((option) => option.value === period)?.label ?? "Period");

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => {
          setOpen(!open);
          setCustom(false);
          setDraftFrom(from);
          setDraftTo(to);
        }}
        aria-haspopup="dialog"
        aria-expanded={open}
        title="Choose the period"
        className={cn(CONTROL, "text-slate-800", open && "border-ink-700")}
      >
        <Calendar className="size-3.5 text-slate-600" aria-hidden />
        <span className="max-w-[14rem] min-w-[7rem] truncate text-left">{label}</span>
        <ChevronDown
          className={cn("size-3.5 text-slate-600 transition-transform duration-200", open && "rotate-180")}
          aria-hidden
        />
      </button>
      {open ? (
        <div
          role="dialog"
          aria-label="Period"
          className={cn(POPOVER, "right-0", custom ? "w-72 p-3" : "max-h-[320px] w-56 overflow-auto py-1")}
        >
          {custom ? (
            <div className="space-y-3">
              <button
                type="button"
                onClick={() => setCustom(false)}
                className="inline-flex items-center gap-1 text-[14px] 2xl:text-[15px] font-medium text-accent-500 hover:text-accent-400"
              >
                <ChevronLeft className="size-3.5" aria-hidden />
                Back
              </button>
              {(["from", "to"] as const).map((which) => (
                <label key={which} className="block space-y-1">
                  <span className={OVERLINE}>{which === "from" ? "From" : "To"}</span>
                  <input
                    type="date"
                    max={today}
                    value={which === "from" ? draftFrom : draftTo}
                    onChange={(event) => (which === "from" ? setDraftFrom : setDraftTo)(event.target.value)}
                    className={cn(
                      "field-input block h-9 w-full bg-ink-950 px-3 py-0 text-[14px] 2xl:text-[15px]",
                      invalid && filled && "border-red-500",
                    )}
                  />
                </label>
              ))}
              {invalid && filled ? (
                <p className="text-[14px] 2xl:text-[15px] text-red-600">The start must be on or before the end, and not in the future.</p>
              ) : null}
              <button
                type="button"
                disabled={invalid}
                onClick={() => {
                  onCustom(draftFrom, draftTo);
                  setOpen(false);
                }}
                className="btn-primary h-9 w-full !py-0 !text-[14px] 2xl:!text-[15px] disabled:opacity-40"
              >
                Apply
              </button>
            </div>
          ) : (
            PERIOD_GROUPS.map((group) => (
              <div key={group.label} className="py-1">
                <p className="px-3 pt-1 pb-1 text-[13px] font-medium tracking-[0.06em] text-slate-500 uppercase 2xl:text-[14px]">
                  {group.label}
                </p>
                {group.values.map((value) => {
                  const option = ANALYTICS_PERIODS.find((candidate) => candidate.value === value);
                  const active = period === value;
                  return (
                    <button
                      key={value}
                      type="button"
                      onClick={() => {
                        if (value === "custom") {
                          setCustom(true);
                          return;
                        }
                        onPreset(value);
                        setOpen(false);
                      }}
                      className={cn(
                        "flex w-full items-center justify-between px-3 py-2 text-left text-[14px] 2xl:text-[15px] transition-colors",
                        active ? "bg-ink-850 font-medium text-white" : "text-slate-800 hover:bg-ink-850",
                      )}
                    >
                      {option?.label ?? value}
                      {active ? <Check className="size-3.5 text-accent-500" aria-hidden /> : null}
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// demand vs supply
// ---------------------------------------------------------------------------

/**
 * Demand vs supply: what customers asked for (enquiry lines in the period) by
 * crane type and capacity band, against the vendor cranes that match and how
 * many of them are free today. "Short" means more lines are still unsourced
 * than there are matching cranes free.
 */
function SupplyCoverage({ rows }: { rows: AnalyticsCoverage["categories"] }) {
  const flagOf = (row: AnalyticsCoverage["categories"][number]): { label: string; tone: string } | null => {
    if (row.unsourced > 0 && row.matchingCranes === 0) return { label: "No supply", tone: "bg-red-500/10 text-red-600" };
    if (row.unsourced > row.freeNow) return { label: "Short", tone: "bg-red-500/10 text-red-600" };
    if (row.unsourced > 0 && row.matchingVendors <= 1) return { label: "One vendor", tone: "bg-amber-500/15 text-amber-700" };
    return null;
  };
  const th = "py-2.5 pr-4 text-left text-[13px] font-medium tracking-[0.06em] text-slate-500 uppercase whitespace-nowrap 2xl:text-[14px]";
  const td = cn(MONO, "py-3 pr-4 text-right text-slate-700");
  return (
    <SectionCard
      title="Demand vs supply"
      subtitle="Cranes customers asked for this period, against vendor cranes of the same type and size"
    >
      {rows.length === 0 ? (
        <Empty text="No enquiry lines in this period" />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[820px] text-[15px] 2xl:text-[16px]">
            <thead className="border-b border-ink-800">
              <tr>
                <th scope="col" className={th}>Crane</th>
                <th scope="col" className={cn(th, "text-right")}>Lines asked</th>
                <th scope="col" className={cn(th, "text-right")}>Booked</th>
                <th scope="col" className={cn(th, "text-right")}>Still sourcing</th>
                <th scope="col" className={cn(th, "text-right")}>Vendor cranes</th>
                <th scope="col" className={cn(th, "text-right")}>Free today</th>
                <th scope="col" className={cn(th, "pr-0")}><span className="sr-only">Flag</span></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-ink-800">
              {rows.map((row) => {
                const flag = flagOf(row);
                return (
                  <tr key={`${row.code}-${row.band}`}>
                    <td className="py-3 pr-4">
                      <span className="font-medium text-white">{craneTypeLabel(row.name)}</span>
                      <span className="ml-1.5 text-slate-500">{row.band}</span>
                    </td>
                    <td className={td}>{formatNumber(row.lines)}</td>
                    <td className={td}>{formatNumber(row.booked)}</td>
                    <td className={cn(td, row.unsourced > 0 && "font-semibold text-white")}>
                      {formatNumber(row.unsourced)}
                      {row.cancelled > 0 ? (
                        <span className="ml-1 text-[13px] font-normal text-slate-500 2xl:text-[14px]">· {row.cancelled} cancelled</span>
                      ) : null}
                    </td>
                    <td className={td}>
                      {formatNumber(row.matchingCranes)}
                      <span className="ml-1 text-[13px] text-slate-500 2xl:text-[14px]">
                        · {formatNumber(row.matchingVendors)} {row.matchingVendors === 1 ? "vendor" : "vendors"}
                      </span>
                    </td>
                    <td className={td}>{formatNumber(row.freeNow)}</td>
                    <td className="py-3 text-right whitespace-nowrap">
                      {flag ? (
                        <span className={cn("rounded-md px-2 py-0.5 text-[13px] font-medium 2xl:text-[14px]", flag.tone)}>
                          {flag.label}
                        </span>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </SectionCard>
  );
}

// ---------------------------------------------------------------------------
// page
// ---------------------------------------------------------------------------

export function AnalyticsPage() {
  const { user } = useAuth();
  const { theme } = useTheme();
  const tokens = tokensFor(theme);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const routeSearch = useSearch({ strict: false }) as Record<string, unknown>;
  const [notice, setNotice] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [tables, setTables] = useState<Record<string, boolean>>({});

  const isAdmin = user?.role === "admin_user";
  const state = parseAnalyticsSearch(routeSearch);
  const range = resolveAnalyticsPeriod(state);
  const previousRaw = analyticsPreviousRange(range);
  const previous = previousRaw?.from && previousRaw.to ? { from: previousRaw.from, to: previousRaw.to } : null;

  useEffect(() => {
    const desired = analyticsSearchParams(state, range);
    const keys = ["period", "from", "to", "granularity", "compare", "vendor", "sales", "category", "status"] as const;
    const same = keys.every((key) => (routeSearch[key] ?? "") === (desired[key] ?? ""));
    if (same) return;
    void navigate({ to: "/app/analytics", search: desired, replace: true });
  }, [
    routeSearch,
    state.period,
    state.from,
    state.to,
    state.granularity,
    state.compare,
    state.vendor,
    state.sales,
    state.category,
    state.status,
    range.from,
    range.to,
    navigate,
  ]);

  // Deltas are always shown, so the previous period is always requested.
  const filters: AnalyticsFilters = { ...analyticsFilters(state, range, isAdmin), compare: true };
  const previousFilters: AnalyticsFilters | null = previous
    ? { ...filters, from: previous.from, to: previous.to, compare: false }
    : null;
  const queryKey = [
    "analytics",
    filters.from,
    filters.to,
    filters.vendorId ?? "",
    filters.salesUserId ?? "",
    filters.category ?? "",
    filters.status ?? "",
    filters.granularity,
  ] as const;

  const summaryQuery = useQuery({ queryKey: [...queryKey, "summary"], queryFn: () => loadAnalyticsSummary(filters) });
  const conversionQuery = useQuery({
    queryKey: [...queryKey, "conversion"],
    queryFn: () => loadAnalyticsConversion(filters),
  });
  const vendorsQuery = useQuery({ queryKey: [...queryKey, "vendors"], queryFn: () => loadAnalyticsVendors(filters) });
  const coverageQuery = useQuery({ queryKey: [...queryKey, "coverage"], queryFn: () => loadAnalyticsCoverage(filters) });
  const tatQuery = useQuery({ queryKey: [...queryKey, "tat"], queryFn: () => loadAnalyticsTat(filters) });
  const lostQuery = useQuery({ queryKey: [...queryKey, "lost"], queryFn: () => loadAnalyticsLost(filters) });
  const negotiationQuery = useQuery({
    queryKey: [...queryKey, "negotiation"],
    queryFn: () => loadAnalyticsNegotiation(filters),
  });
  const prevConversionQuery = useQuery({
    queryKey: ["analytics", "previous", previousFilters?.from ?? "", ...queryKey.slice(2), "conversion"],
    queryFn: () => loadAnalyticsConversion(previousFilters as AnalyticsFilters),
    enabled: previousFilters !== null,
  });

  const summary = summaryQuery.data;
  const conversion = conversionQuery.data;
  const vendors = vendorsQuery.data;
  const tat = tatQuery.data;
  const lost = lostQuery.data;
  const negotiation = negotiationQuery.data;
  const prevConversion = prevConversionQuery.data;
  const hasData = (summary?.counts.created ?? 0) > 0;
  const granularity = state.granularity;

  const trend = useMemo<TrendPoint[]>(() => {
    const map = new Map((conversion?.series ?? []).map((row) => [bucketKey(row.bucket), row]));
    return bucketKeys(filters.from, filters.to, granularity).map((key) => {
      const row = map.get(key);
      return {
        label: formatBucket(key, granularity),
        sent: row?.sent ?? 0,
        awarded: row?.awarded ?? 0,
        rate: row?.conversionRate ?? null,
      };
    });
  }, [conversion, filters.from, filters.to, granularity]);

  const vendorValue = useMemo<CategoryRow[]>(
    () =>
      [...(vendors?.vendors ?? [])]
        .filter((row) => row.awardedRfqs > 0)
        .sort((a, b) => b.awardedRfqs - a.awardedRfqs || a.vendorName.localeCompare(b.vendorName))
        .slice(0, 10)
        .map((row) => ({ name: row.vendorName, value: row.awardedRfqs })),
    [vendors],
  );

  const vendorTat = useMemo<CategoryRow[]>(
    () =>
      [...(tat?.byVendor ?? [])]
        .filter((row) => row.avgHours !== null)
        .sort((a, b) => (b.avgHours ?? 0) - (a.avgHours ?? 0))
        .slice(0, 10)
        .map((row) => ({ name: row.vendorName, value: row.avgHours ?? 0 })),
    [tat],
  );

  const lostReasons = useMemo<CategoryRow[]>(
    () =>
      [...(lost?.reasons ?? [])]
        .sort((a, b) => b.count - a.count)
        .slice(0, 10)
        .map((row) => ({ name: row.reason, value: row.count })),
    [lost],
  );

  const savings = useMemo<CategoryRow[]>(
    () =>
      [...(negotiation?.byVendor ?? [])]
        .filter((row) => row.savings > 0)
        .sort((a, b) => b.savings - a.savings)
        .slice(0, 10)
        .map((row) => ({ name: row.vendorName, value: row.savings })),
    [negotiation],
  );

  const statusData = useMemo(() => {
    const colors: Record<string, string> = {
      OPEN: tokens.primary,
      AWARDED: tokens.success,
      DRAFT: tokens.neutral,
      CANCELLED: tokens.destructive,
    };
    const counts = new Map((summary?.statusSplit ?? []).map((row) => [row.status, row.count]));
    return STATUS_ORDER.map((status) => ({
      status,
      name: STATUS_LABEL[status] ?? status,
      count: counts.get(status) ?? 0,
      color: colors[status] ?? tokens.neutral,
    })).filter((row) => row.count > 0);
  }, [summary?.statusSplit, tokens]);

  const aging = useMemo<CategoryRow[]>(
    () => (summary?.aging ?? []).map((row) => ({ name: row.label, value: row.count })),
    [summary?.aging],
  );

  const options = useMemo(
    () => ({
      vendors: (summary?.options.vendors ?? []).map((vendor) => ({ value: vendor.id, label: vendor.name })),
      sales: (summary?.options.salesUsers ?? []).map((sales) => ({ value: sales.id, label: sales.name })),
      categories: (summary?.options.categories ?? []).map((category) => ({
        value: category.code,
        label: category.name,
      })),
    }),
    [summary?.options],
  );

  function apply(next: AnalyticsSearchState) {
    void navigate({
      to: "/app/analytics",
      search: analyticsSearchParams(next, resolveAnalyticsPeriod(next)),
      replace: true,
    });
  }

  function setPreset(period: AnalyticsSearchState["period"]) {
    const suggested: AnalyticsGranularity = period === "fy" ? "month" : period === "90d" ? "week" : "day";
    apply({ ...state, period, from: null, to: null, granularity: suggested });
  }

  function refresh() {
    setNotice(null);
    setExportError(null);
    void queryClient.invalidateQueries({ queryKey: ["analytics"] });
  }

  function exportCsv() {
    if (!summary) return;
    setExportError(null);
    setNotice(null);
    try {
      downloadAnalyticsCsv({ summary, conversion, vendors, tat, lost, negotiation });
      setNotice("CSV downloaded.");
    } catch (cause) {
      setExportError(cause instanceof Error ? cause.message : "The CSV could not be prepared.");
    }
  }

  const activeFilters = [state.vendor, state.category, state.status].filter(Boolean).length;
  const periodLabel =
    state.period === "custom"
      ? formatRange(range.from, range.to)
      : (ANALYTICS_PERIODS.find((option) => option.value === state.period)?.label ?? "");
  const scope = state.period === "custom" ? `from ${periodLabel}` : `in the ${periodLabel.toLowerCase()}`;

  const tableToggle = (key: string) => (
    <ViewToggle table={Boolean(tables[key])} onChange={(value) => setTables({ ...tables, [key]: value })} />
  );
  const showTable = (key: string) => Boolean(tables[key]);
  const categoryTable = (
    rows: CategoryRow[],
    header: [string, string],
    format: (value: number) => string,
    emphasis?: boolean,
  ): TableSpec => ({
    columns: header,
    rows: rows.map((row) => [row.name, format(row.value)]),
    emphasis: emphasis ? 1 : undefined,
  });

  const agingTotal = aging.reduce((sum, row) => sum + row.value, 0);
  const agingTable: TableSpec = {
    columns: ["Age", "Open RFQs", "Share"],
    rows: [
      ...aging.map((row) => [
        row.name,
        formatNumber(row.value),
        agingTotal > 0 ? `${Math.round((row.value / agingTotal) * 100)}%` : "—",
      ]),
      ["Total", formatNumber(agingTotal), agingTotal > 0 ? "100%" : "—"],
    ],
    emphasis: 1,
  };

  const avgTat = summary?.kpis.avgTatHours.value ?? null;
  const tatOverSla = Boolean(tat && avgTat !== null && avgTat > tat.slaHours);

  return (
    <div className={enquiryPageClass(theme, "pb-16 font-[450]")}>
      {/* ------------------------------------------------------------ header */}
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          <PageBackButton className="mb-1 text-slate-600 hover:text-white" />
          <h1 className="enq-serif text-[28px] leading-tight font-medium tracking-tight text-white 2xl:text-[32px]">
            Analytics
          </h1>
          <p className="mt-1.5 text-[15px] 2xl:text-[16px] text-slate-500">
            RFQ volume, conversion, vendor speed and negotiation for the period.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={exportCsv}
            disabled={!summary}
            className={cn(CONTROL, "text-slate-800")}
            title="Download every figure as CSV"
          >
            <Download className="size-3.5" aria-hidden />
            Export CSV
          </button>
          <button
            type="button"
            onClick={refresh}
            disabled={summaryQuery.isFetching}
            aria-label="Refresh analytics"
            title="Refresh"
            className={cn(CONTROL, "w-9 justify-center px-0 text-slate-800")}
          >
            <RefreshCw className={cn("size-3.5", summaryQuery.isFetching && "animate-spin")} aria-hidden />
          </button>
        </div>
      </div>

      {/* -------------------------------------------------------- filter bar */}
      <section aria-label="Filters" className={cn(CARD, "mt-6 flex flex-wrap items-center gap-2 p-3")}>
        <span className={cn(OVERLINE, "mr-1")}>Filters</span>
        <div className="grid min-w-0 flex-1 grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
          <FilterSelect
            label="Vendor"
            allLabel="All vendors"
            value={state.vendor}
            options={options.vendors}
            onChange={(value) => apply({ ...state, vendor: value })}
          />
          <FilterSelect
            label="Crane category"
            allLabel="All categories"
            value={state.category}
            options={options.categories}
            onChange={(value) => apply({ ...state, category: value })}
          />
          <FilterSelect
            label="RFQ status"
            allLabel="All statuses"
            value={state.status}
            options={ANALYTICS_STATUSES.map((option) => ({ value: option.value, label: option.label }))}
            onChange={(value) => apply({ ...state, status: value })}
          />
          {activeFilters > 0 ? (
            <button
              type="button"
              onClick={() => apply({ ...state, vendor: "", sales: "", category: "", status: "" })}
              className="inline-flex h-9 items-center gap-1 px-2 text-[14px] 2xl:text-[15px] font-medium text-slate-600 hover:text-white"
            >
              <X className="size-3.5" aria-hidden />
              Clear ({activeFilters})
            </button>
          ) : null}
        </div>
        <div className="ml-auto">
          <DateRangePicker
            period={state.period}
            from={range.from ?? isoDay(new Date())}
            to={range.to ?? isoDay(new Date())}
            onPreset={setPreset}
            onCustom={(from, to) => apply({ ...state, period: "custom", from, to })}
          />
        </div>
      </section>

      {exportError ? (
        <div className="mt-4">
          <Alert title="The export could not be prepared.">{exportError}</Alert>
        </div>
      ) : null}
      {notice ? (
        <p role="status" className="mt-3 text-[14px] 2xl:text-[15px] text-slate-600">
          {notice}
        </p>
      ) : null}

      {/* -------------------------------------------------------------- body */}
      {summaryQuery.isError && !summary ? (
        <div className={cn(CARD, "mt-6 p-5")}>
          <Alert title="Analytics could not be loaded.">
            {summaryQuery.error instanceof Error ? summaryQuery.error.message : "Please try again."}
          </Alert>
          <button type="button" onClick={refresh} className="btn-secondary mt-3">
            <RefreshCw className="size-4" aria-hidden />
            Retry
          </button>
        </div>
      ) : summaryQuery.isPending || !summary ? (
        <div className="mt-6 space-y-6" aria-busy="true" aria-label="Loading analytics">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 sm:gap-4 md:grid-cols-3 lg:grid-cols-6">
            {Array.from({ length: 6 }, (_, index) => (
              <div key={index} className={cn(CARD, "h-[138px] animate-pulse")} />
            ))}
          </div>
          <div className="grid gap-4 lg:grid-cols-2 lg:gap-6">
            <div className={cn(CARD, "h-[300px] animate-pulse")} />
            <div className={cn(CARD, "h-[300px] animate-pulse")} />
          </div>
        </div>
      ) : (
        <>
          {/* KPI row */}
          <p className={cn(EYEBROW, "mt-6")}>
            Period · {periodLabel}
            {previous ? (
              <span className="tracking-normal normal-case"> · vs {formatRange(previous.from, previous.to)}</span>
            ) : null}
          </p>
          <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 sm:gap-4 md:grid-cols-3 lg:grid-cols-6">
            <KpiCard
              icon={Send}
              label="Total RFQs"
              value={formatNumber(summary.counts.created)}
              tone="neutral"
              tokens={tokens}
              footnote={`${formatNumber(summary.counts.sent)} sent${summary.counts.cancelled ? ` · ${formatNumber(summary.counts.cancelled)} cancelled` : ""}`}
              title="Every RFQ created in the period, cancelled ones included."
            />
            <KpiCard
              icon={BadgeCheck}
              label="Awarded"
              value={formatNumber(conversion?.overall.awarded ?? summary.counts.awarded)}
              tone="good"
              tokens={tokens}
              delta={
                <Delta current={conversion?.overall.awarded} previous={prevConversion?.overall.awarded} better="higher" />
              }
            />
            <KpiCard
              icon={Percent}
              label="Conversion rate"
              value={formatPercent2(summary.kpis.conversionRate.value)}
              tone="info"
              tokens={tokens}
              delta={
                <Delta
                  current={summary.kpis.conversionRate.value}
                  previous={summary.kpis.conversionRate.previous}
                  better="higher"
                  kind="pts"
                />
              }
              footnote={`${formatNumber(summary.counts.awarded)} of ${formatNumber(summary.counts.created)} created`}
              title="Awarded RFQs divided by every RFQ created in the period, cancelled ones included."
            />
            <KpiCard
              icon={Clock}
              label="Avg response time"
              value={formatDuration(avgTat)}
              tone={tatOverSla ? "critical" : "neutral"}
              tokens={tokens}
              pulse={tatOverSla}
              delta={<Delta current={avgTat} previous={summary.kpis.avgTatHours.previous} better="lower" />}
              title="Average time from sending an RFQ to the first vendor quote."
            />
            <KpiCard
              icon={IndianRupee}
              label="Awarded value"
              value={summary.kpis.awardedValue.value === null ? "—" : compactMoney(summary.kpis.awardedValue.value)}
              tone="neutral"
              tokens={tokens}
              delta={
                <Delta
                  current={summary.kpis.awardedValue.value}
                  previous={summary.kpis.awardedValue.previous}
                  better="higher"
                />
              }
              footnote={summary.kpis.savings.value ? `${compactMoney(summary.kpis.savings.value)} saved` : undefined}
              title={formatMoney(summary.kpis.awardedValue.value)}
            />
            <KpiCard
              icon={AlertTriangle}
              label="Lost rate"
              value={formatPercent2(summary.kpis.lostRate.value)}
              tone="warning"
              tokens={tokens}
              delta={
                <Delta
                  current={summary.kpis.lostRate.value}
                  previous={summary.kpis.lostRate.previous}
                  better="lower"
                  kind="pts"
                />
              }
              footnote={`${formatNumber(summary.counts.lost)} lost${summary.counts.cancelled ? ` · ${formatNumber(summary.counts.cancelled)} cancelled` : ""}`}
              title="Closed RFQs that were not awarded (cancelled, or open 30+ days with no award), as a share of every closed RFQ."
            />
          </div>

          {!hasData ? (
            <div className={cn(CARD, "mt-6 flex flex-col items-center gap-3 px-6 py-14 text-center")}>
              <p className="text-[14px] 2xl:text-[15px] text-slate-600">No RFQ activity {scope}</p>
              <button type="button" className="btn-secondary" onClick={() => setPreset("90d")}>
                Show the last 90 days
              </button>
            </div>
          ) : (
            <>
              <div className="mt-6 grid grid-cols-1 gap-4 lg:grid-cols-2 lg:gap-6">
                <SectionCard
                  title="RFQ volume"
                  subtitle={`RFQs sent and awarded ${scope}`}
                  right={ANALYTICS_GRANULARITIES.map((option) => (
                    <Chip
                      key={option.value}
                      label={option.label}
                      active={granularity === option.value}
                      onClick={() => apply({ ...state, granularity: option.value })}
                    />
                  ))}
                >
                  {conversion ? (
                    <>
                      <TrendChart data={trend} tokens={tokens} />
                      <div className="mt-3">
                        <LegendDots
                          items={[
                            { label: "Sent", color: tokens.primary, value: formatNumber(conversion.overall.sent) },
                            {
                              label: "Awarded",
                              color: tokens.successLine,
                              value: formatNumber(conversion.overall.awarded),
                            },
                          ]}
                        />
                      </div>
                    </>
                  ) : (
                    <Pending />
                  )}
                </SectionCard>

                <SectionCard title="Sourcing funnel" subtitle={`Where RFQs drop off, ${scope}`}>
                  <SourcingFunnel stages={summary.funnel} tokens={tokens} />
                </SectionCard>

                <SectionCard title="Status distribution" subtitle={`RFQs created ${scope}`}>
                  {statusData.length === 0 ? (
                    <Empty text="No RFQs in scope" />
                  ) : (
                    <DonutChart data={statusData} tokens={tokens} />
                  )}
                </SectionCard>

                <SectionCard title="Open RFQ ageing" subtitle="Open RFQs by time since they were sent">
                  {aging.every((row) => row.value === 0) ? (
                    <Empty text="No open RFQs waiting on vendors" />
                  ) : (
                    <DataTable spec={agingTable} />
                  )}
                </SectionCard>

                <SectionCard title="RFQs awarded by vendor" subtitle="Top 10" right={tableToggle("vendorValue")}>
                  {!vendors ? (
                    <Pending />
                  ) : showTable("vendorValue") ? (
                    <DataTable spec={categoryTable(vendorValue, ["Vendor", "RFQs awarded"], (value) => formatNumber(value))} />
                  ) : vendorValue.length === 0 ? (
                    <Empty text="No awards in this period" />
                  ) : (
                    <HBarChart
                      data={vendorValue}
                      color={tokens.primaryDeep}
                      tokens={tokens}
                      format={(value) => formatNumber(value)}
                      integer
                    />
                  )}
                </SectionCard>

                <SectionCard
                  title="Average TAT analysis"
                  subtitle="Time to first quote by vendor · Top 10 slowest"
                  right={tableToggle("tat")}
                >
                  {!tat ? (
                    <Pending />
                  ) : (
                    <>
                      <div className="mb-4 flex flex-wrap gap-x-8 gap-y-2">
                        <div>
                          <p className={EYEBROW}>Overall avg</p>
                          <p
                            className={cn(MONO, "text-[24px] leading-8 font-semibold")}
                            style={{ color: tokens.destructiveInk }}
                          >
                            {formatDuration(tat.overall.avgHours)}
                          </p>
                        </div>
                        <div>
                          <p className={EYEBROW}>Median</p>
                          <p className={cn(MONO, "text-[24px] leading-8 font-semibold text-white")}>
                            {formatDuration(tat.overall.medianHours)}
                          </p>
                        </div>
                      </div>
                      {showTable("tat") ? (
                        <DataTable
                          spec={categoryTable(vendorTat, ["Vendor", "Avg TAT"], (value) => formatDuration(value), true)}
                          emphasisColor={tokens.destructiveInk}
                        />
                      ) : vendorTat.length === 0 ? (
                        <Empty text="No vendor quotes in this period" height={160} />
                      ) : (
                        <HBarChart
                          data={vendorTat}
                          color={tokens.destructive}
                          tokens={tokens}
                          format={(value) => formatDuration(value)}
                          axisFormat={(value) => formatDuration(value)}
                          reference={{ value: tat.slaHours, label: "SLA" }}
                        />
                      )}
                    </>
                  )}
                </SectionCard>

                <SectionCard title="Why RFQs are lost" subtitle={`Lost RFQs by reason ${scope}`} right={tableToggle("lost")}>
                  {!lost ? (
                    <Pending />
                  ) : showTable("lost") ? (
                    <DataTable spec={categoryTable(lostReasons, ["Reason", "RFQs"], (value) => formatNumber(value))} />
                  ) : lostReasons.length === 0 ? (
                    <Empty text="No lost RFQs in this period" />
                  ) : (
                    <HBarChart
                      data={lostReasons}
                      color={tokens.warning}
                      tokens={tokens}
                      format={(value) => formatNumber(value)}
                      integer
                    />
                  )}
                </SectionCard>

                <SectionCard
                  title="Negotiated savings by vendor"
                  subtitle={
                    negotiation
                      ? `Top 10 · countered ${formatPercent(negotiation.overall.counterRate)} · accepted ${formatPercent(negotiation.overall.counterAcceptanceRate)}`
                      : "Top 10"
                  }
                  right={tableToggle("savings")}
                >
                  {!negotiation ? (
                    <Pending />
                  ) : showTable("savings") ? (
                    <DataTable spec={categoryTable(savings, ["Vendor", "Saved"], (value) => formatMoney(value))} />
                  ) : savings.length === 0 ? (
                    <Empty text="No negotiated savings in this period" />
                  ) : (
                    <HBarChart
                      data={savings}
                      color={tokens.success}
                      tokens={tokens}
                      format={(value) => formatMoney(value)}
                      axisFormat={compactMoney}
                    />
                  )}
                </SectionCard>
              </div>

              <div className="mt-4 lg:mt-6">
                {coverageQuery.data ? (
                  <SupplyCoverage rows={coverageQuery.data.categories} />
                ) : (
                  <div className={cn(CARD, "h-[320px] animate-pulse")} />
                )}
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
