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
  "px-3 py-2.5 text-left text-[12px] font-medium text-slate-500 whitespace-nowrap lg:py-3 lg:text-[13px]";

const CELL_CONTROL =
  "rounded-sm transition-colors hover:text-accent-400 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-500";

/**
 * One palette for both queues. The words still carry the meaning — colour is a
 * second cue, not the only one — but a scan of the KPI row or a column now says
 * immediately whose move it is.
 */
type QueueTone = "amber" | "blue" | "purple" | "emerald";

const QUEUE_DOT: Record<QueueTone | "neutral" | "emerald", string> = {
  amber: "bg-amber-400",
  blue: "bg-blue-400",
  purple: "bg-purple-400",
  neutral: "bg-slate-400",
  emerald: "bg-emerald-400",
};

type KpiTone = QueueTone | "neutral" | "emerald";

const KPI_DOT: Record<KpiTone, string> = {
  neutral: "bg-slate-500",
  blue: "bg-blue-600",
  amber: "bg-amber-600",
  purple: "bg-purple-500",
  emerald: "bg-emerald-600",
};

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

  // Headline numbers read the unfiltered book, so a card never moves with the
  // status filter or search — the same rule the enquiry KPI row follows.
  const kpis = useMemo(() => {
    let vendorTotal = 0;
    let smlTotal = 0;
    for (const row of rows) {
      const queue = quoteQueue(row);
      vendorTotal += queue.vendorTotal;
      smlTotal += queue.smlTotal;
    }
    return { vendorTotal, smlTotal };
  }, [rows]);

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
      <section className="relative flex min-w-0 flex-1 flex-col overflow-hidden rounded-2xl border border-ink-800 bg-ink-900 shadow-[0_24px_70px_-40px_rgba(0,0,0,0.75)]">
        <header className="relative shrink-0 overflow-hidden border-b border-ink-800 bg-gradient-to-br from-ink-850 via-ink-900 to-ink-900">
          <div
            aria-hidden
            className="pointer-events-none absolute -top-28 -left-20 size-72 rounded-full bg-accent-500/10 blur-3xl"
          />
          <div className="relative px-5 pt-4 pb-5 sm:px-6">
            <div className="flex items-center gap-3">
              <PageBackButton className="text-slate-400 hover:text-white" />
            </div>

            <div className="mt-3 flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h1 className="enq-serif text-[26px] leading-none font-semibold tracking-tight text-white sm:text-[30px] lg:text-[34px] xl:text-[38px]">
                  RFQ tracking
                </h1>
              </div>

              {canCreate ? (
                <Link
                  to="/app/rfqs/new"
                  className="btn-primary shrink-0 !h-9 !rounded-xl !px-3 !py-0 !text-[13px] sm:!h-10 sm:!px-4 sm:!text-[14px] lg:!h-11 lg:!text-[15px]"
                >
                  <Plus className="size-4" aria-hidden />
                  New RFQ
                </Link>
              ) : null}
            </div>

            <div className="mt-4 flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
              <div
                role="tablist"
                aria-label="Filter RFQs by status"
                className="flex w-full gap-1 overflow-x-auto rounded-xl border border-ink-800 bg-ink-950/60 p-1 xl:w-auto"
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
                        "shrink-0 rounded-lg px-3 py-1.5 text-[13px] font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-500 lg:px-3.5 lg:py-2 lg:text-[14px]",
                        active
                          ? "bg-slate-900 text-slate-50 shadow-sm"
                          : "text-slate-500 hover:bg-ink-850 hover:text-slate-900",
                      )}
                    >
                      {item.label}
                      <span
                        className={cn(
                          "ml-1.5 text-[12px] tabular-nums lg:text-[13px]",
                          active ? "text-slate-400" : "text-slate-600",
                        )}
                      >
                        {counts[item.value]}
                      </span>
                    </button>
                  );
                })}
              </div>

              <div className="flex w-full items-center gap-2 xl:w-auto">
                <div className="relative min-w-0 flex-1 xl:w-[280px] xl:flex-none">
                  <label htmlFor="rfq-search" className="sr-only">
                    Search RFQs
                  </label>
                  <Search
                    className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-slate-500"
                    aria-hidden
                  />
                  <input
                    id="rfq-search"
                    type="search"
                    value={searchInput}
                    onChange={(event) => setSearchInput(event.target.value)}
                    placeholder="Search RFQ, enquiry, site or crane"
                    className="field-input h-10 w-full rounded-xl py-0 pr-9 pl-9 text-[14px] lg:h-11 lg:text-[15px]"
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

                {activeFilters ? (
                  <button
                    type="button"
                    onClick={clearFilters}
                    className="btn-secondary !h-10 !rounded-xl !px-3 !py-0 !text-[13px] lg:!h-11 lg:!text-[14px]"
                  >
                    Clear
                  </button>
                ) : null}
              </div>
            </div>
          </div>
        </header>

        {query.isError ? null : (
          <div className="shrink-0 border-b border-ink-800 bg-ink-900 px-5 py-4 sm:px-6">
            <div
              role="group"
              aria-label="RFQs at a glance"
              className="grid grid-cols-2 overflow-hidden rounded-xl border border-ink-800 bg-ink-850/40 sm:grid-cols-4"
            >
              <RfqKpiCard
                label="Open RFQs"
                value={counts.OPEN}
                tone="neutral"
                loading={query.isPending}
                className="border-r border-b border-ink-800 sm:border-b-0"
              />
              <RfqKpiCard
                label="Awaiting SML"
                value={kpis.smlTotal}
                tone="blue"
                loading={query.isPending}
                className="border-b border-ink-800 sm:border-r sm:border-b-0"
              />
              <RfqKpiCard
                label="Awaiting vendor"
                value={kpis.vendorTotal}
                tone="amber"
                loading={query.isPending}
                className="border-r border-ink-800"
              />
              <RfqKpiCard
                label="Awarded RFQs"
                value={counts.AWARDED}
                tone="emerald"
                loading={query.isPending}
              />
            </div>
          </div>
        )}

        {query.isError ? null : (
          <div className="flex shrink-0 items-center justify-between gap-3 border-b border-ink-800 bg-ink-900 px-5 py-3 sm:px-6 lg:py-3.5">
            <div className="flex items-baseline gap-2">
              <h2 className="text-[15px] font-medium text-white lg:text-[17px]">RFQ queue</h2>
              <span className="text-[13px] text-slate-500 tabular-nums lg:text-[14px]">
                {visible.length} {visible.length === 1 ? "RFQ" : "RFQs"}
              </span>
            </div>
            <span className="hidden text-[12px] text-slate-500 sm:inline lg:text-[13px]">Newest first</span>
          </div>
        )}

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
              <h2 className="mt-5 text-[18px] font-medium text-white lg:text-[20px]">
                {rows.length === 0 ? "No RFQs yet" : "Nothing matches this view"}
              </h2>
              <p className="mt-1.5 text-[14px] leading-relaxed text-slate-500 lg:text-[15px]">
                {rows.length === 0
                  ? canCreate
                    ? "Raise an RFQ and it will appear here with its vendors, quotes and status."
                    : "No RFQs have been raised yet."
                  : "Try another status or clear the search to see the full queue."}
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
              <ul className="space-y-2.5 p-4 md:hidden">
                {visible.map((row) => {
                  const status = statusDisplay(row.status);
                  const queue = quoteQueue(row);
                  const vendorDetails = vendorDetailLines(queue);
                  const smlDetails = smlDetailLines(queue);
                  return (
                    <li key={row.id}>
                      <Link
                        to="/app/rfqs/$rfqId"
                        params={{ rfqId: row.id }}
                        className="group block rounded-2xl border border-ink-800 bg-ink-850 p-4 transition-colors hover:border-ink-700 hover:bg-ink-800/70"
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <p className="font-mono text-[14px] font-semibold text-white tabular-nums">
                              {row.rfqNumber}
                            </p>
                            <p className="mt-1 text-[12px] text-slate-500">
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
                          <p className="text-[16px] font-medium text-white">
                            {craneTypeLabel(row.craneTypeRef?.name ?? row.craneType)}
                          </p>
                          <span className="rounded-md border border-ink-800 bg-ink-900 px-2 py-0.5 font-mono text-[12px] text-slate-500">
                            {capacityLabel(row)}
                          </span>
                        </div>

                        <div className="mt-1.5 space-y-1 text-[13px] text-slate-500">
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

                        <div className="mt-3 space-y-1.5 border-t border-ink-800 pt-3 text-[13px] text-slate-500">
                          <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
                            <span>awaiting vendor</span>
                            {vendorDetails.length > 0 ? (
                              <>
                                <span className="text-slate-700">·</span>
                                <QueueDetail lines={vendorDetails} />
                              </>
                            ) : (
                              <span className="text-slate-600">-</span>
                            )}
                          </p>
                          <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
                            <span>awaiting SML</span>
                            {smlDetails.length > 0 ? (
                              <>
                                <span className="text-slate-700">·</span>
                                <QueueDetail lines={smlDetails} />
                              </>
                            ) : (
                              <span className="text-slate-600">-</span>
                            )}
                          </p>
                        </div>
                      </Link>
                    </li>
                  );
                })}
              </ul>

              {/* tablet and up: one report, every row reads left to right */}
              <table className="hidden w-full border-collapse text-[14px] md:table lg:text-[15px] xl:text-[16px]">
                <caption className="sr-only">
                  RFQs. Open an RFQ number to see vendors, quotes and audit trail.
                </caption>
                <thead className="sticky top-0 z-10 border-b border-ink-800 bg-ink-900/95 backdrop-blur">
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
                      <span className="flex items-center gap-1.5">
                        <span
                          className={cn("size-1.5 shrink-0 rounded-full", QUEUE_DOT.amber)}
                          aria-hidden
                        />
                        Awaiting vendor
                      </span>
                    </th>
                    <th scope="col" className={TH}>
                      <span className="flex items-center gap-1.5">
                        <span
                          className={cn("size-1.5 shrink-0 rounded-full", QUEUE_DOT.blue)}
                          aria-hidden
                        />
                        Awaiting SML
                      </span>
                    </th>
                    <th scope="col" className={cn(TH, "pr-6 text-right")}>
                      Status
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-ink-800 bg-ink-900">
                  {visible.map((row) => {
                    const status = statusDisplay(row.status);
                    const queue = quoteQueue(row);
                    const vendorDetails = vendorDetailLines(queue);
                    const smlDetails = smlDetailLines(queue);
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
                        <td className="py-4 pr-3 pl-6 align-top whitespace-nowrap lg:py-[18px]">
                          <Link
                            to="/app/rfqs/$rfqId"
                            params={{ rfqId: row.id }}
                            onClick={(event) => event.stopPropagation()}
                            onKeyDown={(event) => event.stopPropagation()}
                            className={cn(
                              CELL_CONTROL,
                              "font-mono text-[14px] font-semibold text-white tabular-nums group-hover:text-accent-400 lg:text-[15px] xl:text-[16px]",
                            )}
                          >
                            {row.rfqNumber}
                          </Link>
                          <p className="mt-1 text-[12px] whitespace-nowrap text-slate-500 lg:text-[13px]">
                            {row.enquiryNo} <span className="text-slate-700">/</span> line {row.lineNo}
                          </p>
                        </td>
                        <td className="px-3 py-4 align-top lg:py-[18px]">
                          <p className="font-medium text-white">
                            {craneTypeLabel(row.craneTypeRef?.name ?? row.craneType)}
                          </p>
                          <span className="mt-1.5 inline-flex rounded-md border border-ink-800 bg-ink-850 px-2 py-0.5 font-mono text-[12px] text-slate-500 lg:text-[13px]">
                            {capacityLabel(row)}
                          </span>
                        </td>
                        <td className="px-3 py-4 align-top lg:py-[18px]">
                          <p className="flex items-center gap-1.5 text-[14px] text-slate-700 lg:text-[15px] xl:text-[16px]">
                            <MapPin className="size-3.5 shrink-0 text-slate-600" aria-hidden />
                            {formatSiteLabel(row)}
                          </p>
                          <p className="mt-1 flex items-center gap-1.5 text-[12px] whitespace-nowrap text-slate-500 lg:text-[13px]">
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
                        <td className="px-3 py-4 align-top lg:py-[18px]">
                          <QueueCell lines={vendorDetails} />
                        </td>
                        <td className="px-3 py-4 align-top lg:py-[18px]">
                          <QueueCell lines={smlDetails} />
                        </td>
                        <td className="py-4 pr-6 pl-3 align-top whitespace-nowrap lg:py-[18px]">
                          <div className="flex items-center justify-end gap-2">
                            <StatusPill
                              tone={rfqStatusTone(row)}
                              className="lg:px-2.5 lg:py-1 lg:text-[14px]"
                            >
                              {status.label}
                            </StatusPill>
                            <ChevronRight
                              className="size-4 text-slate-700 transition-transform group-hover:translate-x-0.5 group-hover:text-accent-400"
                              aria-hidden
                            />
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
  );
}

/**
 * One metric in the queue strip. No icon tile, no saturated label — a colour
 * dot, a small caps label and the number, separated by hairlines. The restraint
 * is what makes the row read as a working instrument rather than a dashboard.
 */
function RfqKpiCard({
  label,
  value,
  tone,
  loading,
  className,
}: {
  label: string;
  value: number;
  tone: KpiTone;
  loading: boolean;
  className?: string;
}) {
  return (
    <div className={cn("flex min-w-0 flex-col px-4 py-3.5 sm:px-5 sm:py-4", className)}>
      <span className="flex items-center gap-1.5">
        <span className={cn("size-1.5 shrink-0 rounded-full", KPI_DOT[tone])} aria-hidden />
        <span className="truncate text-[11px] font-medium tracking-[0.08em] text-slate-500 uppercase lg:text-[12px]">
          {label}
        </span>
      </span>
      {loading ? (
        <span
          className="mt-3 block h-7 w-10 animate-pulse rounded bg-ink-800 motion-reduce:animate-none"
          aria-hidden
        />
      ) : (
        <span className="mt-3 block text-[26px] leading-none font-semibold tracking-tight text-white tabular-nums sm:text-[28px] lg:text-[32px] xl:text-[34px]">
          {value}
        </span>
      )}
    </div>
  );
}

type QueueDetailLine = { text: string; tone: QueueTone };

/** One dotted reason under a headline. Dots keep the colour cue in the words. */
function QueueDetail({ lines }: { lines: QueueDetailLine[] }) {
  if (lines.length === 0) return null;
  return (
    <>
      {lines.map((line, index) => (
        <span key={line.text} className="inline-flex items-center gap-1.5">
          {index > 0 ? <span className="text-slate-700">·</span> : null}
          <span className={cn("size-1.5 shrink-0 rounded-full", QUEUE_DOT[line.tone])} aria-hidden />
          {line.text}
        </span>
      ))}
    </>
  );
}

/**
 * A queue cell's detail lines. The sublines already carry the counts, so the
 * aggregate number would only repeat them; an empty queue shows a dash.
 */
function QueueCell({ lines }: { lines: QueueDetailLine[] }) {
  if (lines.length === 0) {
    return <span className="text-[14px] text-slate-600 lg:text-[15px]">-</span>;
  }
  return (
    <div className="space-y-0.5 text-[13px] leading-snug text-slate-500 lg:text-[14px] xl:text-[15px]">
      {lines.map((detail) => (
        <p key={detail.text} className="flex items-center gap-1.5">
          <span
            className={cn("size-1.5 shrink-0 rounded-full", QUEUE_DOT[detail.tone])}
            aria-hidden
          />
          {detail.text}
        </p>
      ))}
    </div>
  );
}

/**
 * The two queues, split by why the move is where it is.
 *
 * Awaiting vendor: the vendor has not quoted yet, or SML has countered and the
 * vendor has not answered. Awaiting SML: a vendor quote arrived, either as the
 * first quote on the thread or as an answer to an SML counter.
 */
type QuoteQueue = {
  vendorTotal: number;
  vendorNotQuoted: number;
  vendorCounter: number;
  smlTotal: number;
  smlNewQuote: number;
  smlCounter: number;
  smlAccepted: number;
};

function quoteQueue(row: RfqListRow): QuoteQueue {
  // A draft has no threads by design, so nothing is waiting on either side.
  if (row.status === "DRAFT") {
    return {
      vendorTotal: 0,
      vendorNotQuoted: 0,
      vendorCounter: 0,
      smlTotal: 0,
      smlNewQuote: 0,
      smlCounter: 0,
      smlAccepted: 0,
    };
  }
  // An invited vendor with no thread had no crane tagged, so it has not quoted
  // either and belongs with the vendors still to send a first quote.
  const untagged = row.recipients.filter((recipient) => recipient.threadStatus === null).length;
  const vendorNotQuoted = row.awaitingVendorFirstQuoteCount + untagged;
  const vendorCounter = row.awaitingVendorCounterCount;
  return {
    vendorTotal: vendorNotQuoted + vendorCounter,
    vendorNotQuoted,
    vendorCounter,
    smlTotal: row.awaitingSmlCount,
    smlNewQuote: row.awaitingSmlFirstQuoteCount,
    smlCounter: row.awaitingSmlCounterCount,
    smlAccepted: row.awaitingSmlAcceptedCount,
  };
}

function countLabel(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

function vendorDetailLines(queue: QuoteQueue): QueueDetailLine[] {
  return [
    ...(queue.vendorNotQuoted > 0
      ? [{ text: countLabel(queue.vendorNotQuoted, "no quote yet", "no quotes yet"), tone: "amber" as const }]
      : []),
    ...(queue.vendorCounter > 0
      ? [
          {
            text: countLabel(
              queue.vendorCounter,
              "counter sent · awaiting vendor",
              "counters sent · awaiting vendor",
            ),
            tone: "purple" as const,
          },
        ]
      : []),
  ];
}

function smlDetailLines(queue: QuoteQueue): QueueDetailLine[] {
  return [
    ...(queue.smlNewQuote > 0
      ? [
          {
            text: countLabel(queue.smlNewQuote, "new quote to review", "new quotes to review"),
            tone: "blue" as const,
          },
        ]
      : []),
    ...(queue.smlCounter > 0
      ? [
          {
            text: countLabel(
              queue.smlCounter,
              "vendor counter to review",
              "vendor counters to review",
            ),
            tone: "purple" as const,
          },
        ]
      : []),
    ...(queue.smlAccepted > 0
      ? [
          {
            text: countLabel(
              queue.smlAccepted,
              "accepted counter · award decision due",
              "accepted counters · award decision due",
            ),
            tone: "emerald" as const,
          },
        ]
      : []),
  ];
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
