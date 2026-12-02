import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Inbox, Search, X } from "lucide-react";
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
import {
  VENDOR_RESPONSE_COPY,
  VENDOR_STATUS_LABELS,
  VENDOR_STATUS_TONES,
  VENDOR_STATUS_VALUES,
  isVendorRfqStatus,
} from "@/lib/vendor-rfq-display";

/**
 * The vendor's RFQ inbox (briefs 7.6 and 7.8).
 *
 * Every fact comes from `/api/vendor/rfqs`. The server scopes the rows to the
 * signed-in vendor and shapes the thread counts, so the browser never invents a
 * response status or does arithmetic over offer versions. Each row carries the
 * same `rollupStatus` the detail header uses; the list only names it.
 *
 * The reading order matches the internal RFQ report: which RFQ, what crane,
 * where and when, how many quotes and requirements, then the response state.
 * The view lives in the URL so Back from a detail screen returns to this list.
 */

type StatusFilter = VendorRfqStatus | "ALL";
type SortKey = "turn" | "threads" | "newest" | "rfq";
type InboxSearch = { status?: VendorRfqStatus; q?: string; delivery?: "FAILED" };

const STATUS_FILTERS: ReadonlyArray<{ value: StatusFilter; label: string }> = [
  { value: "ALL", label: "All statuses" },
  ...VENDOR_STATUS_VALUES.map((value) => ({
    value,
    label: VENDOR_STATUS_LABELS[value],
  })),
];

const SORTS: ReadonlyArray<{ value: SortKey; label: string }> = [
  { value: "turn", label: VENDOR_RESPONSE_COPY.sortFirst },
  { value: "threads", label: "Most crane quotes" },
  { value: "newest", label: "Newest RFQ" },
  { value: "rfq", label: "RFQ number A–Z" },
];

const TH = "px-3 py-2.5 text-left text-[13px] font-semibold tracking-[0.08em] text-slate-600 uppercase whitespace-nowrap";

const CELL_CONTROL =
  "rounded-sm transition-colors hover:text-accent-400 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-500";

function parseStatus(value: unknown): StatusFilter {
  return isVendorRfqStatus(value) ? value : "ALL";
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
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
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
  const count = row.needsMyActionCount;
  return `${count} crane quote${count === 1 ? "" : "s"} need${count === 1 ? "s" : ""} action`;
}

function offerValue(row: VendorInboxRow): string {
  return row.latestQuotationTotal === null ? "—" : formatInr(row.latestQuotationTotal, 0);
}

function offerCaption(row: VendorInboxRow): string {
  return row.latestQuotationTotal !== null ? "Latest offer" : "No offer yet";
}

function emptyMessage(filter: StatusFilter): string {
  switch (filter) {
    case "YOUR_TURN":
      return "Nothing needs your response right now. New requests from SML appear here.";
    case "AWAITING_SML":
      return "Nothing is waiting on SML right now.";
    case "AWARDED":
      return "No RFQs have been awarded yet.";
    case "CLOSED":
      return "No RFQs are closed.";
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
  const [sort, setSort] = useState<SortKey>("turn");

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
        },
      });
    }, 250);

    return () => window.clearTimeout(timer);
  }, [searchInput, search, statusFilter, routeSearch.delivery, navigate]);

  useEffect(() => {
    setSearchInput((current) => (current.trim() === search ? current : search));
  }, [search]);

  const rfqs = useQuery({
    queryKey: ["vendor-rfqs", "inbox"],
    queryFn: () => listVendorRfqs({}),
  });

  // The filter, its count and the status pill all read the server's rollup, so
  // an RFQ can never appear under "Awaiting your response" while showing a different status.
  const rows = rfqs.data?.rfqs ?? [];

  const counts = useMemo<Record<StatusFilter, number>>(
    () => ({
      ALL: rows.length,
      YOUR_TURN: rows.filter((row) => row.rollupStatus === "YOUR_TURN").length,
      AWAITING_SML: rows.filter((row) => row.rollupStatus === "AWAITING_SML").length,
      AWARDED: rows.filter((row) => row.rollupStatus === "AWARDED").length,
      CLOSED: rows.filter((row) => row.rollupStatus === "CLOSED").length,
    }),
    [rows],
  );

  const visible = useMemo(() => {
    const needle = search.toLowerCase();
    return rows
      .filter((row) => {
        if (statusFilter !== "ALL" && row.rollupStatus !== statusFilter) return false;
        if (!needle) return true;
        return [row.rfqNumber, row.siteLocation, row.siteStateName, row.craneTypeName].some(
          (value) => value.toLowerCase().includes(needle),
        );
      })
      .sort((a, b) => compareRows(a, b, sort));
  }, [rows, statusFilter, search, sort]);

  const activeFilters = statusFilter !== "ALL" || Boolean(search);

  function changeStatus(next: StatusFilter) {
    void navigate({
      to: "/app/rfqs",
      replace: true,
      search: {
        delivery: routeSearch.delivery,
        status: next === "ALL" ? undefined : next,
        q: search || undefined,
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
      },
    });
  }

  function clearFilters() {
    setSearchInput("");
    void navigate({
      to: "/app/rfqs",
      replace: true,
      search: { delivery: routeSearch.delivery },
    });
  }

  function openRfq(rfqId: string) {
    void navigate({ to: "/app/rfqs/$rfqId", params: { rfqId } });
  }

  return (
    <div className={enquiryPageClass(theme, "flex h-[calc(100dvh-49px)]")}>
      <section className="enq-card flex min-w-0 flex-1 flex-col overflow-hidden">
        <header className="shrink-0 border-b border-ink-800 bg-ink-900 px-5 pt-4 pb-3 sm:px-6">
          <PageBackButton className="text-slate-400 hover:text-white" />

          <div className="mt-3 flex flex-wrap items-center justify-between gap-x-6 gap-y-4">
            <div className="min-w-[140px] flex-1">
              <h1 className="enq-serif text-[26px] leading-tight font-semibold text-white">
                My RFQs
              </h1>
              <p className="mt-1 text-[14px] text-slate-500">
                {rows.length} total
                {activeFilters ? ` · ${visible.length} matching` : ""}
              </p>
            </div>

            <div className="flex w-full flex-wrap items-end justify-start gap-3 sm:w-auto sm:justify-end">
              <div className="flex w-[190px] flex-col gap-1">
                <label
                  htmlFor="vendor-rfq-status"
                  className="text-[13px] font-medium tracking-[0.1em] text-slate-400 uppercase"
                >
                  Status
                </label>
                <select
                  id="vendor-rfq-status"
                  value={statusFilter}
                  onChange={(event) => changeStatus(parseStatus(event.target.value))}
                  className="field-input h-9 px-2 text-[14px]"
                >
                  {STATUS_FILTERS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                      {rfqs.data ? ` (${counts[option.value]})` : ""}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex w-[190px] flex-col gap-1">
                <label
                  htmlFor="vendor-rfq-sort"
                  className="text-[13px] font-medium tracking-[0.1em] text-slate-400 uppercase"
                >
                  Sort
                </label>
                <select
                  id="vendor-rfq-sort"
                  value={sort}
                  onChange={(event) => setSort(event.target.value as SortKey)}
                  className="field-input h-9 px-2 text-[14px]"
                >
                  {SORTS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex w-[240px] flex-col gap-1">
                <label
                  htmlFor="vendor-rfq-search"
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
                    id="vendor-rfq-search"
                    type="search"
                    value={searchInput}
                    onChange={(event) => setSearchInput(event.target.value)}
                    placeholder="RFQ, site or crane"
                    className="field-input h-9 w-full py-0 pr-9 pl-9 text-[14px]"
                  />
                  {searchInput ? (
                    <button
                      type="button"
                      onClick={clearSearch}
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
            </div>
          </div>

        </header>

        <div className="min-h-0 flex-1 overflow-auto">
          {rfqs.isLoading ? (
            <TableSkeleton />
          ) : rfqs.error ? (
            <div className="mx-auto max-w-xl p-6">
              <p className="text-[16px] font-medium text-white">Could not load your RFQs.</p>
              <p className="mt-1 text-[14px] text-slate-500">{(rfqs.error as Error).message}</p>
              <button
                type="button"
                onClick={() => void rfqs.refetch()}
                className="btn-secondary mt-4 !py-1.5 !text-[14px]"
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
                <>
                  <p className="mt-4 text-[14px] leading-relaxed text-slate-600">
                    No RFQs match “{search}”
                  </p>
                  <button
                    type="button"
                    onClick={clearSearch}
                    className="btn-secondary mt-5 !py-1.5 !text-[14px]"
                  >
                    Clear search
                  </button>
                </>
              ) : (
                <p className="mt-4 text-[14px] leading-relaxed text-slate-600">
                  {emptyMessage(statusFilter)}
                </p>
              )}
            </div>
          ) : (
            <table className="w-full min-w-[980px] border-collapse text-[15px]">
              <caption className="sr-only">
                RFQs sent to your company. Open an RFQ number to read it and quote.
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
                    Quotes
                  </th>
                  <th scope="col" className={TH}>
                    Offer
                  </th>
                  <th scope="col" className={cn(TH, "pr-6")}>
                    Status
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ink-800 bg-ink-900">
                {visible.map((row) => {
                  return (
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
                      className="fiori-row cursor-pointer align-top"
                    >
                      <td className="py-3.5 pr-3 pl-6 align-top whitespace-nowrap">
                        <Link
                          to="/app/rfqs/$rfqId"
                          params={{ rfqId: row.rfqId }}
                          onClick={(event) => event.stopPropagation()}
                          onKeyDown={(event) => event.stopPropagation()}
                          className={cn(CELL_CONTROL, "font-mono font-medium text-white tabular-nums")}
                        >
                          {row.rfqNumber}
                        </Link>
                        <div className="mt-0.5">
                          {row.unread ? <Badge tone="blue">New</Badge> : null}
                        </div>
                      </td>
                      <td className="px-3 py-3.5 align-top">
                        <p className="font-medium text-white">{row.craneTypeName}</p>
                        <p className="enq-value-mono mt-0.5 text-[13px] whitespace-nowrap">
                          {row.capacityT} t · qty {row.quantity}
                        </p>
                      </td>
                      <td className="px-3 py-3.5 align-top">
                        <p className="text-[14px] text-slate-300">{placeOf(row)}</p>
                        <p className="mt-0.5 text-[13px] whitespace-nowrap text-slate-500">
                          {neededLine(row)}
                        </p>
                      </td>
                      <td className="px-3 py-3.5 align-top whitespace-nowrap">
                        <p className="text-[14px] text-slate-300 tabular-nums">
                          {plural(row.quotationCount, "quote")}
                        </p>
                        <p className="mt-0.5 text-[13px] whitespace-nowrap text-slate-500 tabular-nums">
                          {plural(row.threadCount, "crane")} required
                        </p>
                      </td>
                      <td className="px-3 py-3.5 align-top whitespace-nowrap">
                        <p className="text-[14px] text-slate-300 tabular-nums">
                          {offerValue(row)}
                        </p>
                        <p className="mt-0.5 text-[13px] whitespace-nowrap text-slate-500">
                          {offerCaption(row)}
                        </p>
                      </td>
                      <td className="py-3.5 pr-6 pl-3 align-top whitespace-nowrap">
                        <StatusPill tone={VENDOR_STATUS_TONES[row.rollupStatus]}>
                          {VENDOR_STATUS_LABELS[row.rollupStatus]}
                        </StatusPill>
                        <p className="mt-0.5 text-[13px] whitespace-nowrap text-slate-500">
                          {activityLine(row)}
                        </p>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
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
