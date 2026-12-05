import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import {
  CalendarDays,
  ChevronRight,
  Inbox,
  MapPin,
  Plus,
  Search,
  X,
} from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { PageBackButton } from "@/components/ui/page-back-button";
import { StatusPill, type StatusPillTone } from "@/components/ui/status-pill";
import { cn } from "@/lib/cn";
import { useAuth } from "@/lib/auth";
import { enquiryPageClass } from "@/lib/enquiryLayout";
import {
  listRfqs,
  type RfqListRow,
  type RfqStatus,
} from "@/lib/rfqs";
import {
  durationLabel,
  formatStartShort,
  statusDisplay,
} from "@/lib/rfq-display";
import { craneTypeLabel, siteLabel as formatSiteLabel } from "@/lib/format";
import { useTheme } from "@/lib/theme";
import { VendorRfqIndexPage } from "@/routes/app/vendor-rfqs";

/**
 * RFQ tracking list.
 *
 * One ruled report surface, with the same reading order on every row: which
 * RFQ, what crane, where and when, how many vendors replied, and the current
 * status. Cards made each item a separate object and hid the comparison between
 * rows; the table makes the queue legible at a glance.
 */

type Tab = RfqStatus | "ALL";

const TABS: ReadonlyArray<{ value: Tab; label: string }> = [
  { value: "ALL", label: "All" },
  { value: "DRAFT", label: "Draft" },
  { value: "OPEN", label: "Open" },
  { value: "AWARDED", label: "Awarded" },
  { value: "CANCELLED", label: "Cancelled" },
];

const TH =
  "px-3 py-2.5 text-left text-[13px] font-medium tracking-[0.06em] uppercase text-slate-500 whitespace-nowrap 2xl:text-[14px]";

const TOOL_BUTTON =
  "inline-flex h-8 items-center gap-1.5 rounded-md border border-ink-800 bg-ink-900 px-2.5 text-[14px] font-medium text-slate-700 transition-colors hover:border-ink-700 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-500 2xl:h-9 2xl:text-[15px]";

const CELL_CONTROL =
  "rounded-sm transition-colors hover:text-accent-400 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-500";


export function RfqIndexPage() {
  const { user } = useAuth();
  if (user?.role === "vendor_user") return <VendorRfqIndexPage />;
  return <RfqTrackingPage canCreate={user?.role === "sales_user"} />;
}

export function RfqTrackingPage({ canCreate }: { canCreate: boolean }) {
  const { theme } = useTheme();
  const navigate = useNavigate();
  const [tab, setTab] = useState<Tab>("ALL");
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");

  const query = useQuery({
    queryKey: ["rfqs", "list"],
    queryFn: () => listRfqs({}),
  });

  const rows = query.data?.rfqs ?? [];

  // Typing filters a local list; a short debounce keeps the field smooth on a
  // long queue without making each keystroke feel like a request.
  useEffect(() => {
    if (searchInput === search) return;
    const timer = window.setTimeout(() => setSearch(searchInput.trim()), 180);
    return () => window.clearTimeout(timer);
  }, [searchInput, search]);

  const counts = useMemo(() => {
    const next: Record<Tab, number> = {
      ALL: rows.length,
      DRAFT: 0,
      OPEN: 0,
      AWARDED: 0,
      CANCELLED: 0,
    };
    for (const row of rows) next[row.status] += 1;
    return next;
  }, [rows]);

  const visible = useMemo(() => {
    const needle = search.toLowerCase();
    return rows
      .filter((row) => tab === "ALL" || row.status === tab)
      .filter(
        (row) =>
          !needle ||
          `${row.rfqNumber} ${row.enquiryNo} ${row.siteLocation} ${row.craneType}`
            .toLowerCase()
            .includes(needle),
      )
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }, [rows, tab, search]);

  const activeFilters = tab !== "ALL" || Boolean(search);
  const clearFilters = () => {
    setTab("ALL");
    setSearchInput("");
    setSearch("");
  };

  const openRfq = (rfqId: string) => {
    void navigate({ to: "/app/rfqs/$rfqId", params: { rfqId } });
  };

  return (
    <div className={enquiryPageClass(theme, "flex h-[calc(100dvh-var(--app-header-h))] gap-5 overflow-hidden font-[450]")}>
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* header: same type and spacing as the enquiry list */}
        <div className="mb-4 flex shrink-0 flex-wrap items-end justify-between gap-x-6 gap-y-3">
          <div className="min-w-0">
            <PageBackButton className="mb-1 text-slate-500 hover:text-white" />
            <h1 className="enq-serif text-[28px] leading-tight font-medium tracking-tight text-white 2xl:text-[32px]">
              RFQ tracking
            </h1>
          </div>
          {canCreate ? (
            <Link to="/app/rfqs/new" className="btn-primary btn-gradient !py-2 !text-[15px] 2xl:!text-[16px]">
              <Plus className="size-4" aria-hidden />
              New RFQ
            </Link>
          ) : null}
        </div>

      <section className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-ink-800 bg-ink-900 shadow-[0_1px_2px_rgba(16,24,40,0.04)]">
        <div className="flex shrink-0 flex-wrap items-center gap-2 px-4 pt-4 2xl:px-5 2xl:pt-5">
          <div
            role="tablist"
            aria-label="Filter RFQs by status"
            className="flex items-center gap-0.5 overflow-x-auto rounded-lg bg-ink-950 p-0.5"
          >
            {TABS.map((item) => {
              const active = tab === item.value;
              return (
                <button
                  key={item.value}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setTab(item.value)}
                  className={cn(
                    "inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-[14px] whitespace-nowrap transition-colors 2xl:h-8 2xl:text-[15px]",
                    active
                      ? "bg-ink-900 font-medium text-white shadow-[0_1px_2px_rgba(16,24,40,0.08)] ring-1 ring-ink-800"
                      : "text-slate-600 hover:text-white",
                  )}
                >
                  {item.label}
                  <span className="text-slate-500 tabular-nums">{counts[item.value]}</span>
                </button>
              );
            })}
          </div>

          <div className="ml-auto flex flex-wrap items-center gap-2">
            <div className="relative">
              <label htmlFor="rfq-search" className="sr-only">
                Search RFQs
              </label>
              <Search
                className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-slate-500"
                aria-hidden
              />
              <input
                id="rfq-search"
                type="search"
                value={searchInput}
                onChange={(event) => setSearchInput(event.target.value)}
                placeholder="Search RFQ, enquiry, site or crane"
                className="field-input h-8 w-60 py-0 pr-7 pl-8 text-[14px] 2xl:h-9 2xl:w-72 2xl:text-[15px]"
              />
              {searchInput ? (
                <button
                  type="button"
                  onClick={() => {
                    setSearchInput("");
                    setSearch("");
                  }}
                  aria-label="Clear search"
                  className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded p-0.5 text-slate-500 hover:text-white"
                >
                  <X className="size-3.5" aria-hidden />
                </button>
              ) : null}
            </div>
            {activeFilters ? (
              <button type="button" onClick={clearFilters} className={TOOL_BUTTON}>
                Clear
              </button>
            ) : null}
          </div>
        </div>

        {/* Table starts right under the toolbar, like the enquiry list. */}
        <div className="mt-4 border-t border-ink-800" />

        <div className="min-h-0 flex-1 overflow-auto">
          {query.isError ? (
            <div className="mx-auto max-w-xl p-6">
              <Alert tone="error" title="Could not load RFQs">
                {query.error instanceof Error ? query.error.message : "Try again in a moment."}
              </Alert>
              <button
                type="button"
                onClick={() => void query.refetch()}
                className="btn-secondary mt-3 !py-1.5 !text-[15px] 2xl:!text-[16px]"
              >
                Retry
              </button>
            </div>
          ) : query.isPending ? (
            <div
              className="space-y-2.5 p-4 md:space-y-0 md:p-0"
              aria-busy="true"
              aria-label="Loading RFQs"
            >
              {[0, 1, 2, 3, 4].map((index) => (
                <div
                  key={index}
                  className="flex animate-pulse items-center gap-8 rounded-2xl border border-ink-800 bg-ink-850 px-4 py-4 motion-reduce:animate-none md:rounded-none md:border-0 md:border-b md:border-ink-800 md:bg-transparent md:px-6"
                >
                  <div className="h-3 w-24 rounded bg-ink-800" />
                  <div className="h-3 w-40 rounded bg-ink-800" />
                  <div className="hidden h-3 w-32 rounded bg-ink-800 md:block" />
                  <div className="hidden h-3 w-28 rounded bg-ink-800 md:block" />
                  <div className="ml-auto h-5 w-24 rounded bg-ink-800" />
                </div>
              ))}
            </div>
          ) : visible.length === 0 ? (
            <div className="mx-auto flex max-w-md flex-col items-center px-6 py-20 text-center">
              <span className="grid size-14 place-items-center rounded-2xl border border-ink-800 bg-ink-850 text-slate-500">
                <Inbox className="size-6" strokeWidth={1.5} aria-hidden />
              </span>
              <h2 className="mt-5 text-[19px] 2xl:text-[20px] font-medium text-white">
                {rows.length === 0 ? "No RFQs yet" : "Nothing matches this view"}
              </h2>
              <p className="mt-1.5 text-[15px] 2xl:text-[16px] leading-relaxed text-slate-500">
                {rows.length === 0
                  ? canCreate
                    ? "Raise an RFQ and it will appear here with its vendors, quotes and status."
                    : "No RFQs have been raised yet."
                  : "Try another status or clear the search to see the full queue."}
              </p>
              {rows.length === 0 && canCreate ? (
                <Link to="/app/rfqs/new" className="btn-primary mt-5 !py-1.5 !text-[15px] 2xl:!text-[16px]">
                  <Plus className="size-4" aria-hidden />
                  New RFQ
                </Link>
              ) : activeFilters ? (
                <button
                  type="button"
                  onClick={clearFilters}
                  className="btn-secondary mt-5 !py-1.5 !text-[15px] 2xl:!text-[16px]"
                >
                  Clear filters
                </button>
              ) : null}
            </div>
          ) : (
            <>
              {/* phone: the same facts, stacked as one object per RFQ */}
              <ul className="space-y-2.5 p-4 md:hidden">
                {visible.map((row) => {
                  const status = statusDisplay(row.status);

                  return (
                    <li key={row.id}>
                      <Link
                        to="/app/rfqs/$rfqId"
                        params={{ rfqId: row.id }}
                        className="group block rounded-2xl border border-ink-800 bg-ink-850 p-4 transition-colors hover:border-ink-700 hover:bg-ink-800/70"
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <p className="font-mono text-[15px] 2xl:text-[16px] font-semibold text-white tabular-nums">
                              {row.rfqNumber}
                            </p>
                            <p className="mt-1 text-[13px] 2xl:text-[14px] text-slate-500">
                              {row.enquiryNo} / line {row.lineNo}
                            </p>
                          </div>
                          <div className="flex items-center gap-2">
                            <StatusPill tone={rfqStatusTone(row)}>{status.label}</StatusPill>
                            <ChevronRight
                              className="size-4 text-slate-600 transition-transform group-hover:translate-x-0.5 group-hover:text-accent-400"
                              aria-hidden
                            />
                          </div>
                        </div>

                        <div className="mt-3 flex flex-wrap items-center gap-2">
                          <p className="text-[17px] 2xl:text-[18px] font-medium text-white">
                            {craneTypeLabel(row.craneTypeRef?.name ?? row.craneType)}
                          </p>
                          <span className="rounded-md border border-ink-800 bg-ink-900 px-2 py-0.5 font-mono text-[13px] 2xl:text-[14px] text-slate-500">
                            {capacityLabel(row)}
                          </span>
                        </div>

                        <div className="mt-1.5 space-y-1 text-[14px] 2xl:text-[15px] text-slate-500">
                          <p className="flex items-center gap-1.5">
                            <MapPin className="size-3.5 shrink-0 text-slate-600" aria-hidden />
                            {formatSiteLabel(row)}
                          </p>
                          <p className="flex items-center gap-1.5">
                            <CalendarDays className="size-3.5 shrink-0 text-slate-600" aria-hidden />
                            {row.startDateTbc
                              ? "Start TBC"
                              : `From ${formatStartShort(row.requiredStartDate)} · ${durationLabel(
                                  row.durationValue,
                                  row.durationUnit,
                                )}`}
                          </p>
                        </div>

                        <div className="mt-3 grid grid-cols-2 gap-3 border-t border-ink-800 pt-3">
                          <BestQuoteCell row={row} />
                          <LastActivityCell row={row} />
                        </div>
                      </Link>
                    </li>
                  );
                })}
              </ul>

              {/* tablet and up: one report, every row reads left to right */}
              <table className="hidden w-full border-collapse text-[15px] md:table 2xl:text-[16px]">
                <caption className="sr-only">
                  RFQs. Open an RFQ number to see vendors, quotes and audit trail.
                </caption>
                <thead className="sticky top-0 z-10 bg-ink-950">
                  <tr>
                    <th scope="col" className={cn(TH, "pl-4 2xl:pl-5")}>
                      RFQ
                    </th>
                    <th scope="col" className={TH}>
                      Crane
                    </th>
                    <th scope="col" className={TH}>
                      Site / start
                    </th>
                    <th scope="col" className={TH}>
                      Lowest quote
                    </th>
                    <th scope="col" className={TH}>
                      Last activity
                    </th>
                    <th scope="col" className={cn(TH, "pr-4 text-right 2xl:pr-5")}>
                      Status
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-ink-800 bg-ink-900">
                  {visible.map((row) => {
                    const status = statusDisplay(row.status);

                    return (
                      <tr
                        key={row.id}
                        onClick={() => openRfq(row.id)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter" || event.key === " ") {
                            event.preventDefault();
                            openRfq(row.id);
                          }
                        }}
                        tabIndex={0}
                        aria-label={`Open RFQ ${row.rfqNumber}`}
                        className="fiori-row group cursor-pointer align-top"
                      >
                        <td className="py-4 pr-3 pl-4 align-top 2xl:pl-5 whitespace-nowrap 2xl:py-[18px]">
                          <Link
                            to="/app/rfqs/$rfqId"
                            params={{ rfqId: row.id }}
                            onClick={(event) => event.stopPropagation()}
                            onKeyDown={(event) => event.stopPropagation()}
                            className={cn(
                              CELL_CONTROL,
                              "font-mono text-[15px] 2xl:text-[16px] font-semibold text-white tabular-nums group-hover:text-accent-400",
                            )}
                          >
                            {row.rfqNumber}
                          </Link>
                          <p className="mt-1 text-[13px] 2xl:text-[14px] whitespace-nowrap text-slate-500">
                            {row.enquiryNo} <span className="text-slate-700">/</span> line {row.lineNo}
                          </p>
                        </td>
                        <td className="px-3 py-4 align-top 2xl:py-[18px]">
                          <p className="font-medium text-white">
                            {craneTypeLabel(row.craneTypeRef?.name ?? row.craneType)}
                          </p>
                          <span className="mt-1.5 inline-flex rounded-md border border-ink-800 bg-ink-850 px-2 py-0.5 font-mono text-[13px] 2xl:text-[14px] text-slate-500">
                            {capacityLabel(row)}
                          </span>
                        </td>
                        <td className="px-3 py-4 align-top 2xl:py-[18px]">
                          <p className="flex items-center gap-1.5 text-[15px] 2xl:text-[16px] text-slate-700">
                            <MapPin className="size-3.5 shrink-0 text-slate-600" aria-hidden />
                            {formatSiteLabel(row)}
                          </p>
                          <p className="mt-1 flex items-center gap-1.5 text-[13px] 2xl:text-[14px] whitespace-nowrap text-slate-500">
                            <CalendarDays
                              className="size-3.5 shrink-0 text-slate-600"
                              aria-hidden
                            />
                            {row.startDateTbc
                              ? "Start TBC"
                              : `From ${formatStartShort(row.requiredStartDate)} · ${durationLabel(
                                  row.durationValue,
                                  row.durationUnit,
                                )}`}
                          </p>
                        </td>
                        <td className="px-3 py-4 align-top 2xl:py-[18px]">
                          <BestQuoteCell row={row} />
                        </td>
                        <td className="px-3 py-4 align-top 2xl:py-[18px]">
                          <LastActivityCell row={row} />
                        </td>
                        <td className="py-4 pr-4 pl-3 align-top 2xl:pr-5 whitespace-nowrap 2xl:py-[18px]">
                          <div className="flex items-center justify-end gap-2">
                            <StatusPill
                              tone={rfqStatusTone(row)}
                              className="lg:px-2.5 lg:py-1 lg:text-[14px]"
                            >
                              {status.label}
                            </StatusPill>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </>
          )}
        </div>
      </section>
      </div>
    </div>
  );
}

/** "₹12.4 L", "₹1.25 Cr", "₹85,000": how sales reads rental totals. */
function compactInr(value: number): string {
  if (value >= 1_00_00_000) return `₹${(value / 1_00_00_000).toFixed(2).replace(/\.?0+$/, "")} Cr`;
  if (value >= 1_00_000) return `₹${(value / 1_00_000).toFixed(1).replace(/\.0$/, "")} L`;
  return `₹${Math.round(value).toLocaleString("en-IN")}`;
}

/** "just now", "12m ago", "3h ago", "2d ago", then the date. */
function timeAgo(iso: string): string {
  const minutes = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short" });
}

/** The lowest live vendor quote, who sent it, and how many quotes are in. */
function BestQuoteCell({ row }: { row: RfqListRow }) {
  if (!row.bestQuote) {
    return (
      <div>
        <p className="text-slate-500">No quotes yet</p>
        <p className="mt-1 text-[13px] text-slate-500 2xl:text-[14px]">
          {row.status === "DRAFT"
            ? "Not sent"
            : `${row.recipientCount} vendor${row.recipientCount === 1 ? "" : "s"} invited`}
        </p>
      </div>
    );
  }
  const { total, vendorName, liveQuotes, awarded } = row.bestQuote;
  return (
    <div className="min-w-0">
      <p className="font-semibold text-white tabular-nums">{compactInr(total)}</p>
      <p className="mt-1 truncate text-[13px] text-slate-500 2xl:text-[14px]" title={vendorName}>
        {awarded ? <span className="font-medium text-emerald-600">Awarded · </span> : null}
        {vendorName}
        {!awarded && liveQuotes > 1 ? ` · ${liveQuotes} quotes` : ""}
        {awarded && liveQuotes > 1 ? ` · ${liveQuotes} cranes` : ""}
      </p>
    </div>
  );
}

/** The newest thing that happened, and when. The dot says whose move it was. */
function LastActivityCell({ row }: { row: RfqListRow }) {
  const activity = row.lastActivity;
  if (!activity) return <span className="text-slate-500">—</span>;
  const dot =
    activity.by === "vendor" ? "bg-amber-500" : activity.by === "sml" ? "bg-blue-500" : "bg-slate-400";
  return (
    <div className="min-w-0">
      <p className="flex items-start gap-1.5 text-slate-700">
        <span className={cn("mt-2 size-1.5 shrink-0 rounded-full", dot)} aria-hidden />
        <span className="line-clamp-2">{activity.text}</span>
      </p>
      <p className="mt-1 pl-3 text-[13px] text-slate-500 2xl:text-[14px]" title={new Date(activity.at).toLocaleString("en-IN")}>
        {timeAgo(activity.at)}
      </p>
    </div>
  );
}

function capacityLabel(row: RfqListRow): string {
  const capacity = `${row.capacityT} t`;
  return row.quantity > 1 ? `${capacity} · ${row.quantity} cranes` : capacity;
}

function rfqStatusTone(row: RfqListRow): StatusPillTone {
  switch (row.status) {
    case "DRAFT":
      return "neutral";
    case "AWARDED":
      return "emerald";
    case "CANCELLED":
      return "muted";
    default:
      return "blue";
  }
}

// Re-exported for the detail screen, which imports these from here.
export { RFQ_STATUS_LABELS } from "@/lib/rfqs";
export { statusTone } from "@/lib/rfq-display";
export { formatCalendarDate, formatDate, formatDateTime } from "@/lib/format";
