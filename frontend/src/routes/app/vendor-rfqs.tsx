import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Inbox, Search, X } from "lucide-react";
import {
  craneTypeLabel,
  formatCapacityT,
  formatDateTime,
  formatDateShort,
  formatIstDayMonth,
} from "@/lib/format";
import {
  formatInr,
  listVendorRfqs,
  type VendorInboxRow,
  type VendorRfqStatus,
} from "@/lib/quotations";
import { Badge } from "@/components/ui/badge";
import { PageBackButton } from "@/components/ui/page-back-button";
import { StatusPill } from "@/components/ui/status-pill";
import { cn } from "@/lib/cn";
import { enquiryPageClass } from "@/lib/enquiryLayout";
import { useTheme } from "@/lib/theme";
import { RFQ_STATUS_LABELS, type RfqStatus } from "@/lib/rfqs";
import { rfqStatusPillTone } from "@/lib/rfq-display";
import { VENDOR_RESPONSE_COPY } from "@/lib/vendor-rfq-display";

/**
 * The vendor's RFQ inbox (briefs 7.6 and 7.8).
 *
 * Every fact comes from `/api/vendor/rfqs`. The server scopes the rows to the
 * signed-in vendor and shapes the thread counts, so the browser never invents
 * a response status or does arithmetic over offer versions.
 *
 * The status tabs and pills name the RFQ's own status — the same Draft / Open /
 * Awarded / Expired / Cancelled words the SML side uses. The response rollup
 * only drives the default sort and the row's action button.
 *
 * The reading order matches the internal RFQ report: which RFQ, what crane,
 * where and when, how many quotes and requirements, then the response state.
 * The view lives in the URL so Back from a detail screen returns to this list.
 */

type StatusFilter = RfqStatus | "ALL";
type SortKey = "turn" | "threads" | "newest" | "rfq";
type InboxSearch = { status?: RfqStatus; q?: string; delivery?: "FAILED"; sort?: string };

/** The RFQ statuses a vendor can actually see (a draft is never sent to one). */
const VENDOR_RFQ_STATUSES: ReadonlyArray<RfqStatus> = ["OPEN", "AWARDED", "EXPIRED", "CANCELLED"];

const STATUS_FILTERS: ReadonlyArray<{ value: StatusFilter; label: string }> = [
  { value: "ALL", label: "All statuses" },
  ...VENDOR_RFQ_STATUSES.map((value) => ({
    value,
    label: RFQ_STATUS_LABELS[value],
  })),
];

const SORTS: ReadonlyArray<{ value: SortKey; label: string }> = [
  { value: "turn", label: VENDOR_RESPONSE_COPY.sortFirst },
  { value: "threads", label: "Most crane quotes" },
  { value: "newest", label: "Newest RFQ" },
  { value: "rfq", label: "RFQ number A–Z" },
];

const TH =
  "px-3 py-2.5 text-left text-[13px] font-medium tracking-[0.06em] uppercase text-slate-500 whitespace-nowrap 2xl:text-[14px]";

const TOOL_CONTROL =
  "h-8 rounded-md border border-ink-800 bg-ink-900 px-2.5 text-[14px] font-medium text-slate-700 transition-colors hover:border-ink-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-500 2xl:h-9 2xl:text-[15px]";

/** Cell padding and the secondary line, as on the enquiry list. */
const TD = "px-3 py-4 align-top 2xl:py-[18px]";
const SUB = "mt-1 text-[14px] whitespace-nowrap text-slate-500 2xl:text-[15px]";

const CELL_CONTROL =
  "rounded-sm transition-colors hover:text-accent-400 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-500";

function parseStatus(value: unknown): StatusFilter {
  return typeof value === "string" && VENDOR_RFQ_STATUSES.includes(value as RfqStatus)
    ? (value as RfqStatus)
    : "ALL";
}

/** Sort keys are validated against the URL so a hand-typed value is dropped. */
function parseSort(value: unknown): SortKey {
  return SORTS.some((option) => option.value === value) ? (value as SortKey) : "turn";
}

function byRfqNumber(a: VendorInboxRow, b: VendorInboxRow): number {
  return b.rfqNumber.localeCompare(a.rfqNumber, undefined, { numeric: true });
}

function compareRows(a: VendorInboxRow, b: VendorInboxRow, sort: SortKey): number {
  switch (sort) {
    case "turn": {
      const aTurn = a.rollupStatus === "YOUR_TURN";
      const bTurn = b.rollupStatus === "YOUR_TURN";
      if (aTurn !== bTurn) return aTurn ? -1 : 1;
      return byRfqNumber(a, b);
    }
    case "threads":
      return (
        b.threadCount - a.threadCount ||
        b.quotationCount - a.quotationCount ||
        byRfqNumber(a, b)
      );
    case "rfq":
      return a.rfqNumber.localeCompare(b.rfqNumber, undefined, { numeric: true });
    default:
      return byRfqNumber(a, b);
  }
}

function plural(value: number, noun: string): string {
  return `${value} ${noun}${value === 1 ? "" : "s"}`;
}

function titleCase(value: string): string {
  return value.replace(/[A-Za-z][A-Za-z'’-]*/g, (word) => {
    return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
  });
}

/** "Pune, Maharashtra", without repeating a state already typed into the city. */
function placeOf(row: VendorInboxRow): string {
  const [cityPart] = row.siteLocation.split(",");
  const city = titleCase((cityPart ?? row.siteLocation).trim());
  const state = titleCase(row.siteStateName.trim());
  if (!city) return state;
  if (!state) return city;

  const key = (value: string) => value.toLowerCase().replace(/[^a-z]/g, "");
  if (key(city).endsWith(key(state))) return city;
  return `${city}, ${state}`;
}

function startLabel(iso: string): string | null {
  if (Number.isNaN(new Date(iso).getTime())) return null;
  return formatDateShort(iso);
}

function startHasPassed(iso: string): boolean {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return false;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return date.getTime() < today.getTime();
}

function neededLine(row: VendorInboxRow): string {
  const duration = `${row.durationValue} ${
    row.durationUnit === "MONTHS" ? "month" : "day"
  }${row.durationValue === 1 ? "" : "s"}`;

  if (startHasPassed(row.requiredStartDate)) return "Start date has passed";
  const start = startLabel(row.requiredStartDate);
  return start ? `Needed from ${start} · ${duration}` : `Needed for ${duration}`;
}

function activityLine(row: VendorInboxRow): string {
  if (row.needsMyActionCount === 0) return "No action needed";
  if (row.threadCount === 0) return "Quote a crane from your fleet";
  const count = row.needsMyActionCount;
  return `${count} crane quote${count === 1 ? "" : "s"} need${count === 1 ? "s" : ""} action`;
}

function offerValue(row: VendorInboxRow): string {
  return row.latestQuotationTotal === null ? "—" : formatInr(row.latestQuotationTotal, 0);
}

function offerCaption(row: VendorInboxRow): string {
  return row.latestQuotationTotal !== null ? "Latest offer" : "No offer yet";
}

function timeAgo(iso: string): string {
  const minutes = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days}d ago`;
  return formatIstDayMonth(iso);
}

function shortDate(calendarDate: string): string {
  return formatDateShort(calendarDate);
}

/**
 * How many of the vendor's Available cranes fit (same type, within 50 t of the
 * RFQ's capacity), and whether any is free for the whole hire period.
 */
function MatchingCranesCell({ row }: { row: VendorInboxRow }) {
  const { fit, freeForPeriod, nextFreeDate } = row.matchingCranes;
  if (fit === 0) {
    return (
      <>
        <p className="text-slate-500">None in your fleet</p>
        <p className={SUB}>
          No available {formatCapacityT(Math.max(0, row.capacityT - 50))}–{formatCapacityT(row.capacityT + 50)} crane of this type
        </p>
      </>
    );
  }
  const dot = freeForPeriod > 0 ? "bg-emerald-500" : "bg-amber-500";
  const caption =
    freeForPeriod > 0
      ? `${freeForPeriod} free for the hire period`
      : nextFreeDate
        ? `Free for this long from ${shortDate(nextFreeDate)}`
        : "None free for the hire period";
  return (
    <>
      <p className="flex items-center gap-1.5 text-slate-700 tabular-nums">
        <span className={cn("size-1.5 shrink-0 rounded-full", dot)} aria-hidden />
        {plural(fit, "crane")} fit
      </p>
      <p className={cn(SUB, "pl-3 tabular-nums")}>{caption}</p>
    </>
  );
}

/** The newest event on the RFQ: SML's moves in blue, the vendor's own in grey. */
function LastActivityCell({ row }: { row: VendorInboxRow }) {
  const activity = row.lastActivity;
  const dot = activity.by === "vendor" ? "bg-slate-400" : "bg-blue-500";
  return (
    <>
      <p className="flex items-start gap-1.5 text-slate-700">
        <span className={cn("mt-2 size-1.5 shrink-0 rounded-full", dot)} aria-hidden />
        <span>{activity.text}</span>
      </p>
      <p className={cn(SUB, "pl-3")} title={formatDateTime(activity.at)}>
        {timeAgo(activity.at)}
      </p>
    </>
  );
}

function waitedFor(iso: string): string {
  const hours = Math.max(0, (Date.now() - new Date(iso).getTime()) / 3_600_000);
  if (hours < 1) return "under an hour";
  if (hours < 24) return plural(Math.round(hours), "hour");
  return plural(Math.round(hours / 24), "day");
}

/**
 * The to-do line above the table: what is waiting on the vendor and how old the
 * oldest item is. The default sort already puts these rows first.
 */
function WaitingOnYou({ rows }: { rows: VendorInboxRow[] }) {
  const waiting = rows.filter((row) => row.rollupStatus === "YOUR_TURN");
  if (waiting.length === 0) {
    return (
      <div className="mb-3 flex shrink-0 items-center gap-2.5 rounded-xl border border-ink-800 bg-ink-900 px-4 py-2.5 text-[15px] 2xl:px-5 2xl:text-[16px]">
        <span className="size-2 rounded-full bg-emerald-500" aria-hidden />
        <span className="font-medium text-white">You're all caught up.</span>
        <span className="text-slate-500">Nothing is waiting on you.</span>
      </div>
    );
  }
  const toQuote = waiting.filter((row) => !row.quoted).length;
  const counters = waiting.reduce((sum, row) => sum + row.pendingCounterCount, 0);
  const oldest = waiting
    .map((row) => row.waitingSince)
    .filter((value): value is string => value !== null)
    .sort()[0];
  const parts = [
    toQuote > 0 ? `${toQuote} to quote` : null,
    counters > 0 ? `${plural(counters, "SML counter")} to answer` : null,
    oldest ? `oldest waiting ${waitedFor(oldest)}` : null,
  ].filter(Boolean);
  return (
    <div
      role="status"
      className="mb-3 flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-amber-500/30 bg-amber-500/[0.06] px-4 py-2.5 text-[15px] 2xl:px-5 2xl:text-[16px]"
    >
      <span className="relative flex size-2" aria-hidden>
        <span className="absolute inline-flex size-full animate-ping rounded-full bg-amber-500 opacity-60 motion-reduce:animate-none" />
        <span className="relative inline-flex size-2 rounded-full bg-amber-500" />
      </span>
      <span className="font-medium text-white tabular-nums">
        {waiting.length} RFQ{waiting.length === 1 ? " needs" : "s need"} your reply
      </span>
      {parts.length > 0 ? (
        <span className="text-slate-600 tabular-nums">{parts.join(" · ")}</span>
      ) : null}
    </div>
  );
}

/** Tinted to match each status pill, so rows separate at a glance. */
const ACTION_TONES: Record<VendorRfqStatus, string> = {
  YOUR_TURN: "",
  AWAITING_SML:
    "border-blue-500/40 bg-blue-500/10 text-blue-600 hover:border-blue-500/60 hover:bg-blue-500/20",
  AWARDED:
    "border-emerald-500/40 bg-emerald-500/10 text-emerald-600 hover:border-emerald-500/60 hover:bg-emerald-500/20",
  CLOSED: "border-ink-700 bg-ink-900 text-slate-700 hover:border-slate-400 hover:text-white",
  EXPIRED: "border-ink-700 bg-ink-900 text-slate-700 hover:border-slate-400 hover:text-white",
};

/**
 * The row's next step. Every row gets one, the same size, so the column reads
 * evenly: the red button only where the vendor owes a reply, an outlined one
 * elsewhere. Each opens the Quotations tab, at the waiting crane quote if any.
 */
function RowAction({ row }: { row: VendorInboxRow }) {
  const yourTurn = row.rollupStatus === "YOUR_TURN";
  const label = yourTurn
    ? row.pendingCounterCount > 0 || row.quoted
      ? "Respond"
      : "Quote now"
    : row.rollupStatus === "AWAITING_SML"
      ? "View offer"
      : row.rollupStatus === "AWARDED"
        ? "View award"
        : "View history";
  return (
    <Link
      to="/app/rfqs/$rfqId"
      params={{ rfqId: row.rfqId }}
      search={{ tab: "quotations", thread: row.actionThreadId ?? undefined }}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
      className={cn(
        "row-action group/action inline-flex h-8 min-w-[124px] items-center justify-center gap-1.5 rounded-md px-3 text-[14px] font-medium whitespace-nowrap",
        "shadow-[0_1px_2px_rgba(16,24,40,0.10)] transition-[transform,box-shadow,background-color,border-color,color] duration-150 ease-out",
        "hover:-translate-y-px hover:shadow-[0_4px_10px_-2px_rgba(16,24,40,0.18)] active:translate-y-0 active:scale-[0.97] active:shadow-[0_1px_2px_rgba(16,24,40,0.10)]",
        "motion-reduce:transition-none motion-reduce:hover:translate-y-0 motion-reduce:active:scale-100 2xl:h-9 2xl:text-[15px]",
        yourTurn
          ? "btn-gradient border border-transparent text-[#ffffff] hover:shadow-[0_6px_14px_-4px_rgba(220,38,38,0.5)]"
          : cn(
              "border focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-500",
              ACTION_TONES[row.rollupStatus],
            ),
      )}
    >
      {label}
      <ArrowRight
        className="size-3.5 transition-transform duration-150 ease-out group-hover/action:translate-x-0.5 motion-reduce:transition-none"
        aria-hidden
      />
    </Link>
  );
}

function emptyMessage(filter: StatusFilter): string {
  switch (filter) {
    case "OPEN":
      return "No RFQs are open right now. New requests from SML appear here.";
    case "AWARDED":
      return "No RFQs have been awarded yet.";
    case "EXPIRED":
      return "No RFQs have expired.";
    case "CANCELLED":
      return "No RFQs have been cancelled.";
    default:
      return "Nothing has been sent to your company yet.";
  }
}

export function VendorRfqIndexPage() {
  const { theme } = useTheme();
  const routeSearch = useSearch({ strict: false }) as InboxSearch;
  const navigate = useNavigate();

  const statusFilter = parseStatus(routeSearch.status);
  const search = routeSearch.q?.trim() ?? "";

  const [searchInput, setSearchInput] = useState(search);
  const [sort, setSort] = useState<SortKey>(() => parseSort(routeSearch.sort));

  useEffect(() => {
    const nextQuery = searchInput.trim();
    if (nextQuery === search) return;

    const timer = window.setTimeout(() => {
      void navigate({
        to: "/app/rfqs",
        replace: true,
        search: {
          delivery: routeSearch.delivery,
          status: statusFilter === "ALL" ? undefined : statusFilter,
          q: nextQuery || undefined,
          sort: sort === "turn" ? undefined : sort,
        },
      });
    }, 250);

    return () => window.clearTimeout(timer);
  }, [searchInput, search, statusFilter, sort, routeSearch.delivery, navigate]);

  useEffect(() => {
    setSearchInput((current) => (current.trim() === search ? current : search));
  }, [search]);

  // Drop an invalid sort parameter from the URL on load (e.g. a hand-typed
  // ?sort=xyz); a valid one is kept so the view stays shareable.
  useEffect(() => {
    const rawSort = routeSearch.sort;
    if (rawSort === undefined) return;
    const validSort = parseSort(rawSort);
    if (rawSort === validSort) return;
    void navigate({
      to: "/app/rfqs",
      replace: true,
      search: {
        delivery: routeSearch.delivery,
        status: statusFilter === "ALL" ? undefined : statusFilter,
        q: search || undefined,
        sort: validSort === "turn" ? undefined : validSort,
      },
    });
  }, [routeSearch.sort, routeSearch.delivery, statusFilter, search, navigate]);

  const rfqs = useQuery({
    queryKey: ["vendor-rfqs", "inbox"],
    queryFn: () => listVendorRfqs({}),
  });

  // The filter, its count and the status pill all read the RFQ's own status, so
  // an RFQ can never appear under one tab while showing a different status.
  const rows = rfqs.data?.rfqs ?? [];

  const counts = useMemo<Record<StatusFilter, number>>(
    () => ({
      ALL: rows.length,
      OPEN: rows.filter((row) => row.rfqStatus === "OPEN").length,
      AWARDED: rows.filter((row) => row.rfqStatus === "AWARDED").length,
      EXPIRED: rows.filter((row) => row.rfqStatus === "EXPIRED").length,
      CANCELLED: rows.filter((row) => row.rfqStatus === "CANCELLED").length,
      DRAFT: 0,
    }),
    [rows],
  );

  const visible = useMemo(() => {
    const needle = search.toLowerCase();
    return rows
      .filter((row) => {
        if (statusFilter !== "ALL" && row.rfqStatus !== statusFilter) return false;
        if (!needle) return true;
        return [row.rfqNumber, row.siteLocation, row.siteStateName, craneTypeLabel(row.craneTypeName)].some(
          (value) => value.toLowerCase().includes(needle),
        );
      })
      .sort((a, b) => compareRows(a, b, sort));
  }, [rows, statusFilter, search, sort]);

  function changeStatus(next: StatusFilter) {
    void navigate({
      to: "/app/rfqs",
      replace: true,
      search: {
        delivery: routeSearch.delivery,
        status: next === "ALL" ? undefined : next,
        q: search || undefined,
        sort: sort === "turn" ? undefined : sort,
      },
    });
  }

  function clearSearch() {
    setSearchInput("");
    void navigate({
      to: "/app/rfqs",
      replace: true,
      search: {
        delivery: routeSearch.delivery,
        status: statusFilter === "ALL" ? undefined : statusFilter,
        sort: sort === "turn" ? undefined : sort,
      },
    });
  }

  function changeSort(next: SortKey) {
    setSort(next);
    void navigate({
      to: "/app/rfqs",
      replace: true,
      search: {
        delivery: routeSearch.delivery,
        status: statusFilter === "ALL" ? undefined : statusFilter,
        q: search || undefined,
        sort: next === "turn" ? undefined : next,
      },
    });
  }

  function openRfq(rfqId: string) {
    void navigate({ to: "/app/rfqs/$rfqId", params: { rfqId } });
  }

  return (
    <div className={enquiryPageClass(theme, "flex h-[calc(100dvh-var(--app-header-h))] flex-col overflow-hidden font-[450]")}>
      {/* header: same type and spacing as the enquiry list */}
      <div className="mb-4 flex shrink-0 flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          <PageBackButton className="mb-1 text-slate-500 hover:text-white" />
          <h1 className="enq-serif text-[28px] leading-tight font-medium tracking-tight text-white 2xl:text-[32px]">
            My RFQs
          </h1>
        </div>
      </div>

      {rfqs.data ? <WaitingOnYou rows={rows} /> : null}

      <section className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-ink-800 bg-ink-900 shadow-[0_1px_2px_rgba(16,24,40,0.04)]">
        <div className="flex shrink-0 flex-wrap items-center gap-2 px-4 pt-4 2xl:px-5 2xl:pt-5">
          <div
            role="tablist"
            aria-label="Filter RFQs by status"
            className="flex items-center gap-0.5 overflow-x-auto rounded-lg bg-ink-950 p-0.5"
          >
            {STATUS_FILTERS.map((option) => {
              const active = statusFilter === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => changeStatus(option.value)}
                  className={cn(
                    "inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-[14px] whitespace-nowrap transition-colors 2xl:h-8 2xl:text-[15px]",
                    active
                      ? "bg-ink-900 font-medium text-white shadow-[0_1px_2px_rgba(16,24,40,0.08)] ring-1 ring-ink-800"
                      : "text-slate-600 hover:text-white",
                  )}
                >
                  {option.value === "ALL" ? "All" : option.label}
                  <span className="text-slate-500 tabular-nums">{rfqs.data ? counts[option.value] : "–"}</span>
                </button>
              );
            })}
          </div>

          <div className="ml-auto flex flex-wrap items-center gap-2">
            <label htmlFor="vendor-rfq-sort" className="sr-only">
              Sort
            </label>
            <select
              id="vendor-rfq-sort"
              value={sort}
              onChange={(event) => changeSort(event.target.value as SortKey)}
              className={TOOL_CONTROL}
            >
              {SORTS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
            <div className="relative">
              <label htmlFor="vendor-rfq-search" className="sr-only">
                Search RFQs
              </label>
              <Search
                className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-slate-500"
                aria-hidden
              />
              <input
                id="vendor-rfq-search"
                type="text"
                value={searchInput}
                onChange={(event) => setSearchInput(event.target.value)}
                placeholder="Search RFQ, site or crane"
                className="field-input h-8 w-60 py-0 pr-7 pl-8 text-[14px] 2xl:h-9 2xl:w-72 2xl:text-[15px]"
              />
              {searchInput ? (
                <button
                  type="button"
                  onClick={clearSearch}
                  aria-label="Clear search"
                  className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded p-0.5 text-slate-500 hover:text-white"
                >
                  <X className="size-3.5" aria-hidden />
                </button>
              ) : null}
            </div>
          </div>
        </div>

        <div className="mt-4 border-t border-ink-800" />

        <div className="min-h-0 flex-1 overflow-auto">
          {rfqs.isLoading ? (
            <TableSkeleton />
          ) : rfqs.error ? (
            <div className="mx-auto max-w-xl p-6">
              <p className="text-[16px] font-medium text-white">Could not load your RFQs.</p>
              <p className="mt-1 text-[15px] text-slate-500">{(rfqs.error as Error).message}</p>
              <button
                type="button"
                onClick={() => void rfqs.refetch()}
                className="btn-secondary mt-4 !py-1.5 !text-[15px]"
              >
                Retry
              </button>
            </div>
          ) : visible.length === 0 ? (
            <div className="mx-auto flex max-w-sm flex-col items-center px-6 py-20 text-center">
              <span className="grid size-12 place-items-center rounded-full bg-ink-800 text-slate-500">
                <Inbox className="size-6" strokeWidth={1.5} aria-hidden />
              </span>
              {search ? (
                <p className="mt-4 text-[15px] leading-relaxed text-slate-600">No RFQs match “{search}”</p>
              ) : (
                <p className="mt-4 text-[15px] leading-relaxed text-slate-600">{emptyMessage(statusFilter)}</p>
              )}
            </div>
          ) : (
            <>
            <ul className="divide-y divide-ink-800 lg:hidden">
              {visible.map((row) => (
                <li key={row.recipientId} className="px-4 py-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <Link
                        to="/app/rfqs/$rfqId"
                        params={{ rfqId: row.rfqId }}
                        className="font-semibold text-white tabular-nums hover:underline"
                      >
                        {row.rfqNumber}
                      </Link>
                      {row.unread ? (
                        <span className="ml-2">
                          <Badge tone="blue">New</Badge>
                        </span>
                      ) : null}
                      <p className="mt-1 font-medium text-white">
                        {craneTypeLabel(row.craneTypeName)} · {formatCapacityT(row.capacityT)}
                      </p>
                      <p className="mt-0.5 text-[14px] text-slate-500">
                        {placeOf(row)} · {neededLine(row)}
                      </p>
                    </div>
                    <StatusPill tone={rfqStatusPillTone(row.rfqStatus)}>
                      {RFQ_STATUS_LABELS[row.rfqStatus]}
                    </StatusPill>
                  </div>
                  <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-[14px]">
                    <div>
                      <dt className="text-slate-500">Quotes</dt>
                      <dd className="text-slate-700 tabular-nums">{plural(row.quotationCount, "quote")}</dd>
                    </div>
                    <div>
                      <dt className="text-slate-500">Offer</dt>
                      <dd className="font-semibold text-white tabular-nums">{offerValue(row)}</dd>
                    </div>
                    <div className="col-span-2">
                      <dt className="text-slate-500">Last activity</dt>
                      <dd>
                        <LastActivityCell row={row} />
                      </dd>
                    </div>
                  </dl>
                  <div className="mt-3">
                    <RowAction row={row} />
                  </div>
                </li>
              ))}
            </ul>
            <table className="hidden w-full border-collapse text-[15px] lg:table 2xl:text-[16px]">
              <caption className="sr-only">
                RFQs sent to your company. Open an RFQ number to read it and quote.
              </caption>
              <thead className="sticky top-0 z-10 border-b border-ink-800 bg-ink-900">
                <tr>
                  <th scope="col" className={cn(TH, "pl-4 2xl:pl-5")}>RFQ</th>
                  <th scope="col" className={TH}>Crane</th>
                  <th scope="col" className={cn(TH, "hidden xl:table-cell")}>Your cranes</th>
                  <th scope="col" className={TH}>Site / start</th>
                  <th scope="col" className={TH}>Quotes</th>
                  <th scope="col" className={TH}>Offer</th>
                  <th scope="col" className={cn(TH, "hidden xl:table-cell")}>Last activity</th>
                  <th scope="col" className={TH}>Status</th>
                  <th scope="col" className={cn(TH, "pr-4 2xl:pr-5")}>Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ink-800 bg-ink-900">
                {visible.map((row) => (
                  <tr
                    key={row.recipientId}
                    onClick={() => openRfq(row.rfqId)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        openRfq(row.rfqId);
                      }
                    }}
                    tabIndex={0}
                    aria-label={`Open RFQ ${row.rfqNumber}`}
                    className="fiori-row group cursor-pointer align-top"
                  >
                    <td className={cn(TD, "pl-4 whitespace-nowrap 2xl:pl-5")}>
                      <Link
                        to="/app/rfqs/$rfqId"
                        params={{ rfqId: row.rfqId }}
                        onClick={(event) => event.stopPropagation()}
                        onKeyDown={(event) => event.stopPropagation()}
                        className={cn(CELL_CONTROL, "font-semibold text-white tabular-nums")}
                      >
                        {row.rfqNumber}
                      </Link>
                      {row.unread ? (
                        <div className="mt-1">
                          <Badge tone="blue">New</Badge>
                        </div>
                      ) : null}
                    </td>
                    <td className={TD}>
                      <p className="font-medium text-white">{craneTypeLabel(row.craneTypeName)}</p>
                      <p className={cn(SUB, "tabular-nums")}>{formatCapacityT(row.capacityT)}</p>
                    </td>
                    <td className={cn(TD, "whitespace-nowrap hidden xl:table-cell")}>
                      <MatchingCranesCell row={row} />
                    </td>
                    <td className={TD}>
                      <p className="text-slate-700">{placeOf(row)}</p>
                      <p className={SUB}>{neededLine(row)}</p>
                    </td>
                    <td className={cn(TD, "whitespace-nowrap")}>
                      <p className="text-slate-700 tabular-nums">{plural(row.quotationCount, "quote")}</p>
                      <p className={cn(SUB, "tabular-nums")}>Quote asked for {plural(row.threadCount, "crane")}</p>
                    </td>
                    <td className={cn(TD, "whitespace-nowrap")}>
                      <p className="font-semibold text-white tabular-nums">{offerValue(row)}</p>
                      <p className={SUB}>{offerCaption(row)}</p>
                    </td>
                    <td className={cn(TD, "whitespace-nowrap hidden xl:table-cell")}>
                      <LastActivityCell row={row} />
                    </td>
                    <td className={cn(TD, "whitespace-nowrap")}>
                      <StatusPill
                        tone={rfqStatusPillTone(row.rfqStatus)}
                        className="lg:px-2.5 lg:py-1 lg:text-[14px]"
                      >
                        {RFQ_STATUS_LABELS[row.rfqStatus]}
                      </StatusPill>
                      <p className={SUB}>{activityLine(row)}</p>
                    </td>
                    <td className={cn(TD, "pr-4 2xl:pr-5")}>
                      <RowAction row={row} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            </>
          )}
        </div>
      </section>
    </div>
  );
}

/** Holds the shape of the report while the server read is in flight. */
function TableSkeleton() {
  return (
    <div className="divide-y divide-ink-800" aria-busy="true" aria-label="Loading RFQs">
      {[0, 1, 2, 3, 4].map((index) => (
        <div
          key={index}
          className="flex animate-pulse items-center gap-8 px-6 py-4 motion-reduce:animate-none"
        >
          <div className="h-3 w-24 rounded bg-ink-800" />
          <div className="h-3 w-40 rounded bg-ink-800" />
          <div className="hidden h-3 w-32 rounded bg-ink-800 md:block" />
          <div className="hidden h-3 w-28 rounded bg-ink-800 md:block" />
          <div className="ml-auto h-5 w-24 rounded bg-ink-800" />
        </div>
      ))}
    </div>
  );
}
