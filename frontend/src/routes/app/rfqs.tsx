import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Inbox, Plus, Search, X } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { PageBackButton } from "@/components/ui/page-back-button";
import { StatusPill, type StatusPillTone } from "@/components/ui/status-pill";
import { cn } from "@/lib/cn";
import { useAuth } from "@/lib/auth";
import { enquiryPageClass } from "@/lib/enquiryLayout";
import {
  listRfqs,
  ROLLUPE_STATUS_LABELS,
  type RfqListRow,
  type RfqStatus,
} from "@/lib/rfqs";
import {
  deadlineCountdown,
  durationLabel,
  formatDeadlineDate,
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
 * RFQ, what crane, where and when, how the deadline is doing, what vendors said,
 * and the current status. Cards made each item a separate object and hid the
 * comparison between rows; the table makes the queue legible at a glance.
 */

type Tab = RfqStatus | "ALL";

const TABS: ReadonlyArray<{ value: Tab; label: string }> = [
  { value: "ALL", label: "All" },
  { value: "AWAITING_QUOTES", label: "Awaiting quotes" },
  { value: "QUOTES_RECEIVED", label: "Quotes received" },
  { value: "DRAFT", label: "Draft" },
  { value: "FINALISED", label: "Finalised" },
  { value: "CANCELLED", label: "Cancelled" },
];

const TH = "px-3 py-2.5 text-left text-[13px] font-semibold tracking-[0.08em] text-slate-600 uppercase whitespace-nowrap";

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
      AWAITING_QUOTES: 0,
      QUOTES_RECEIVED: 0,
      DRAFT: 0,
      FINALISED: 0,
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
    <div className={enquiryPageClass(theme, "flex h-[calc(100dvh-49px)]")}>
      <section className="enq-card flex min-w-0 flex-1 flex-col overflow-hidden">
        <header className="shrink-0 border-b border-ink-800 bg-ink-900 px-5 pt-4 pb-4 sm:px-6">
          <PageBackButton className="text-slate-400 hover:text-white" />

          <div className="mt-3 flex flex-wrap items-center justify-between gap-x-6 gap-y-4">
            <div className="min-w-[140px] flex-1">
              <h1 className="enq-serif text-[26px] leading-tight font-semibold text-white">RFQs</h1>
              <p className="mt-1 text-[14px] text-slate-500">
                {rows.length} total
                {activeFilters ? ` · ${visible.length} matching` : ""}
              </p>
            </div>

            <div className="flex w-full flex-wrap items-end justify-start gap-3 sm:w-auto sm:justify-end">
              <div className="flex w-[170px] flex-col gap-1">
                <label
                  htmlFor="rfq-status"
                  className="text-[13px] font-medium tracking-[0.1em] text-slate-400 uppercase"
                >
                  Status
                </label>
                <select
                  id="rfq-status"
                  value={tab}
                  onChange={(event) => setTab(event.target.value as Tab)}
                  className="field-input h-9 px-2 text-[14px]"
                >
                  {TABS.map((item) => (
                    <option key={item.value} value={item.value}>
                      {item.label} ({counts[item.value]})
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex w-[240px] flex-col gap-1">
                <label
                  htmlFor="rfq-search"
                  className="text-[13px] font-medium tracking-[0.1em] text-slate-400 uppercase"
                >
                  Search
                </label>
                <div className="relative">
                  <Search
                    className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-slate-500"
                    aria-hidden
                  />
                  <input
                    id="rfq-search"
                    type="search"
                    value={searchInput}
                    onChange={(event) => setSearchInput(event.target.value)}
                    placeholder="RFQ, enquiry, site or crane"
                    className="field-input h-9 w-full py-0 pr-9 pl-9 text-[14px]"
                  />
                  {searchInput ? (
                    <button
                      type="button"
                      onClick={() => {
                        setSearchInput("");
                        setSearch("");
                      }}
                      aria-label="Clear search"
                      className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-1 text-slate-500 transition-colors hover:text-white"
                    >
                      <X className="size-4" aria-hidden />
                    </button>
                  ) : null}
                </div>
              </div>

              {activeFilters ? (
                <button
                  type="button"
                  onClick={clearFilters}
                  className="btn-secondary !h-9 !py-0 !text-[14px]"
                >
                  Clear filters
                </button>
              ) : null}

              {canCreate ? (
                <Link
                  to="/app/rfqs/new"
                  className="btn-primary !h-9 !py-0 !text-[14px]"
                >
                  <Plus className="size-4" aria-hidden />
                  New RFQ
                </Link>
              ) : null}
            </div>
          </div>
        </header>

        <div className="min-h-0 flex-1 overflow-auto">
          {query.isError ? (
            <div className="mx-auto max-w-xl p-6">
              <Alert tone="error" title="Could not load RFQs">
                {query.error instanceof Error ? query.error.message : "Try again in a moment."}
              </Alert>
              <button
                type="button"
                onClick={() => void query.refetch()}
                className="btn-secondary mt-3 !py-1.5 !text-[14px]"
              >
                Retry
              </button>
            </div>
          ) : query.isPending ? (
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
          ) : visible.length === 0 ? (
            <div className="mx-auto flex max-w-sm flex-col items-center px-6 py-20 text-center">
              <span className="grid size-12 place-items-center rounded-full bg-ink-800 text-slate-500">
                <Inbox className="size-6" strokeWidth={1.5} aria-hidden />
              </span>
              <p className="mt-4 text-[14px] leading-relaxed text-slate-600">
                {rows.length === 0
                  ? canCreate
                    ? "Raise an RFQ and it will appear here with its vendors, replies and deadline."
                    : "No RFQs have been raised yet."
                  : "No RFQs match this status or search."}
              </p>
              {rows.length === 0 && canCreate ? (
                <Link to="/app/rfqs/new" className="btn-primary mt-5 !py-1.5 !text-[14px]">
                  <Plus className="size-4" aria-hidden />
                  New RFQ
                </Link>
              ) : activeFilters ? (
                <button
                  type="button"
                  onClick={clearFilters}
                  className="btn-secondary mt-5 !py-1.5 !text-[14px]"
                >
                  Clear filters
                </button>
              ) : null}
            </div>
          ) : (
            <>
              {/* phone: the same facts, stacked as one object per RFQ */}
              <ul className="divide-y divide-ink-800 md:hidden">
                {visible.map((row) => {
                  const status = statusDisplay(row.status, row.rollupStatus);
                  const replyDetail = rollupDetail(row);
                  const countdown = deadlineCountdown(row.submissionDeadline, row.status);
                  return (
                    <li key={row.id}>
                      <Link
                        to="/app/rfqs/$rfqId"
                        params={{ rfqId: row.id }}
                        className="block px-5 py-3.5 transition-colors hover:bg-ink-850/60"
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <p className="font-mono text-[14px] font-medium text-white tabular-nums">
                              {row.rfqNumber}
                            </p>
                            <p className="enq-label mt-0.5">{row.enquiryNo} / line {row.lineNo}</p>
                          </div>
                          <div className="text-right">
                            <StatusPill tone={rfqStatusTone(row)}>{status.label}</StatusPill>
                            {replyDetail ? (
                              <p className="mt-1 text-[13px] text-slate-500">{replyDetail}</p>
                            ) : null}
                          </div>
                        </div>
                        <p className="mt-2 text-[16px] font-medium text-white">
                          {craneTypeLabel(row.craneTypeRef?.name ?? row.craneType)} ·{" "}
                          {capacityLabel(row)}
                        </p>
                        <p className="mt-0.5 text-[14px] text-slate-500">{formatSiteLabel(row)}</p>
                        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[13px] text-slate-600">
                          <span className={countdownTone(countdown.tone)}>{countdown.label}</span>
                          <span>{responseLabel(row)}</span>
                        </div>
                      </Link>
                    </li>
                  );
                })}
              </ul>

              {/* tablet and up: one report, every row reads left to right */}
              <table className="hidden w-full border-collapse text-[15px] md:table">
                <caption className="sr-only">
                  RFQs. Open an RFQ number to see vendors, quotes and audit trail.
                </caption>
                <thead className="sticky top-0 z-10 border-b border-ink-800 bg-ink-900">
                  <tr>
                    <th scope="col" className={cn(TH, "pl-6")}>
                      RFQ
                    </th>
                    <th scope="col" className={TH}>
                      Crane
                    </th>
                    <th scope="col" className={TH}>
                      Site / start
                    </th>
                    <th scope="col" className={TH}>
                      Deadline
                    </th>
                    <th scope="col" className={TH}>
                      Responses
                    </th>
                    <th scope="col" className={cn(TH, "pr-6")}>
                      Status
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-ink-800 bg-ink-900">
                  {visible.map((row) => {
                    const status = statusDisplay(row.status, row.rollupStatus);
                    const replyDetail = rollupDetail(row);
                    const countdown = deadlineCountdown(row.submissionDeadline, row.status);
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
                        className="fiori-row cursor-pointer align-top"
                      >
                        <td className="py-3.5 pr-3 pl-6 align-top whitespace-nowrap">
                          <Link
                            to="/app/rfqs/$rfqId"
                            params={{ rfqId: row.id }}
                            onClick={(event) => event.stopPropagation()}
                            onKeyDown={(event) => event.stopPropagation()}
                            className={cn(CELL_CONTROL, "font-mono font-medium text-white tabular-nums")}
                          >
                            {row.rfqNumber}
                          </Link>
                          <p className="mt-0.5 text-[13px] whitespace-nowrap text-slate-500">
                            {row.enquiryNo} / line {row.lineNo}
                          </p>
                        </td>
                        <td className="px-3 py-3.5 align-top">
                          <p className="font-medium text-white">
                            {craneTypeLabel(row.craneTypeRef?.name ?? row.craneType)}
                          </p>
                          <p className="enq-value-mono mt-0.5 text-[13px]">{capacityLabel(row)}</p>
                        </td>
                        <td className="px-3 py-3.5 align-top">
                          <p className="text-[14px] text-slate-300">{formatSiteLabel(row)}</p>
                          <p className="mt-0.5 text-[13px] whitespace-nowrap text-slate-500">
                            {row.startDateTbc
                              ? "Start TBC"
                              : `From ${formatStartShort(row.requiredStartDate)} · ${durationLabel(
                                  row.durationValue,
                                  row.durationUnit,
                                )}`}
                          </p>
                        </td>
                        <td className="px-3 py-3.5 align-top whitespace-nowrap">
                          <p className="text-[14px] text-slate-300">
                            {row.status === "DRAFT" ? "Not sent" : formatDeadlineDate(row.submissionDeadline)}
                          </p>
                          <p className={cn("mt-0.5 text-[13px]", countdownTone(countdown.tone))}>
                            {countdown.label}
                          </p>
                        </td>
                        <td className="px-3 py-3.5 align-top whitespace-nowrap">
                          <p className="text-[14px] text-slate-300">{responseLabel(row)}</p>
                          <p className="mt-0.5 text-[13px] text-slate-500">
                            {row.quotedCount} quote{row.quotedCount === 1 ? "" : "s"}
                          </p>
                        </td>
                        <td className="py-3.5 pr-6 pl-3 align-top whitespace-nowrap">
                          <StatusPill tone={rfqStatusTone(row)}>{status.label}</StatusPill>
                          {replyDetail ? (
                            <p className="mt-1 text-[13px] text-slate-500">{replyDetail}</p>
                          ) : null}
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
  );
}

function capacityLabel(row: RfqListRow): string {
  const capacity = `${row.capacityRule === "AT_LEAST" ? "≥ " : ""}${row.capacityT} t`;
  return row.quantity > 1 ? `${capacity} · ${row.quantity} cranes` : capacity;
}

function responseLabel(row: RfqListRow): string {
  if (row.status === "DRAFT") return "Not sent";
  const replied = row.recipientCount - row.pendingCount;
  return `${replied} of ${row.recipientCount} replied`;
}

/** The reply state stays visible, but it is no longer the status pill's word. */
function rollupDetail(row: RfqListRow): string | null {
  if (row.status !== "AWAITING_QUOTES" || !row.rollupStatus) return null;
  const label = ROLLUPE_STATUS_LABELS[row.rollupStatus];
  return label === "Awaiting quotes" ? null : label;
}

function countdownTone(tone: "neutral" | "soon" | "overdue"): string {
  if (tone === "overdue") return "text-red-600";
  if (tone === "soon") return "text-amber-600";
  return "text-slate-500";
}

function rfqStatusTone(row: RfqListRow): StatusPillTone {
  switch (row.status) {
    case "DRAFT":
      return "neutral";
    case "FINALISED":
      return "emerald";
    case "CANCELLED":
      return "muted";
    default:
      return "blue";
  }
}

// Re-exported for the detail screen, which imports these from here.
export { RFQ_STATUS_LABELS } from "@/lib/rfqs";
export { deadlineCountdown, statusTone } from "@/lib/rfq-display";
export { formatCalendarDate, formatDate, formatDateTime } from "@/lib/format";
