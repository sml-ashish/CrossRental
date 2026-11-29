import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Inbox, Search, X } from "lucide-react";
import { formatInr, listVendorRfqs, type VendorInboxRow } from "@/lib/quotations";
import { Badge } from "@/components/ui/badge";
import { PageBackButton } from "@/components/ui/page-back-button";
import { StatusPill, type StatusPillTone } from "@/components/ui/status-pill";
import { cn } from "@/lib/cn";
import { enquiryPageClass } from "@/lib/enquiryLayout";
import { useTheme } from "@/lib/theme";

/**
 * The vendor's RFQ inbox (brief 7.6).
 *
 * The server decides which RFQs exist — one recipient row per enquiry SML
 * actually sent this vendor — and this page fetches that list once. Tabs,
 * counts, search and sort are all derived here, so moving between views is
 * instant and the counts can never disagree with each other.
 *
 * The view lives in the URL: `?response=` selects the tab and `?q=` the search
 * term, so Back from an RFQ returns to the list the vendor left and a filtered
 * list can be bookmarked. The server still governs visibility; the URL only
 * decides which rows are shown.
 *
 * Nothing here may reveal the end customer, the site address, the rental budget
 * or the Sales Partner — `VendorInboxRow` does not carry those fields, so the
 * page cannot print them even by accident.
 */

type Tab = "to-quote" | "quoted" | "closed" | "all";
type Bucket = Exclude<Tab, "all">;
type SortKey = "closing" | "newest" | "biggest" | "counter";
type Group = "soon" | "week" | "later";

type InboxSearch = { response?: string; q?: string; delivery?: "FAILED" };

const TABS: Array<{ value: Tab; label: string }> = [
  { value: "to-quote", label: "To quote" },
  { value: "quoted", label: "Quoted" },
  { value: "closed", label: "Closed" },
  { value: "all", label: "All" },
];

const SORTS: Array<{ value: SortKey; label: string }> = [
  { value: "closing", label: "Closing soonest" },
  { value: "counter", label: "Counter-offers first" },
  { value: "newest", label: "Newest" },
  { value: "biggest", label: "Biggest crane" },
];

const GROUPS: Array<{ value: Group; label: string }> = [
  { value: "soon", label: "Closing soon" },
  { value: "week", label: "This week" },
  { value: "later", label: "Later" },
];

/** Old bookmarks used response statuses as tab values. */
const LEGACY_TABS: Record<string, Tab> = {
  PENDING: "to-quote",
  QUOTED: "quoted",
  CLOSED: "closed",
  EXPIRED: "closed",
  ALL: "all",
};

const MINUTE = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;

function parseTab(value: unknown): Tab {
  if (typeof value !== "string") return "to-quote";
  if (TABS.some((tab) => tab.value === value)) return value as Tab;
  return LEGACY_TABS[value] ?? "to-quote";
}

/**
 * One row, one tab. A closed RFQ can never be counted as live: terminal
 * statuses, a passed deadline and a server refusal all win over anything else.
 * A part-quoted job belongs to Quoted, where it keeps its "quote the other
 * crane" action.
 */
function tabOf(row: VendorInboxRow): Bucket {
  if (
    row.responseStatus === "CLOSED" ||
    row.responseStatus === "EXPIRED" ||
    row.overdue
  ) {
    return "closed";
  }
  // A cancelled or fully awarded RFQ with no quote from this vendor has nothing
  // left to quote. It must leave To quote even when the recipient row was never
  // moved off Pending. A vendor who did quote keeps the Quoted row — their offer
  // stays on record, with its award outcome shown on the detail screen.
  if (
    (row.rfqStatus === "FINALISED" || row.rfqStatus === "CANCELLED") &&
    row.responseStatus !== "QUOTED" &&
    row.quotationCount === 0
  ) {
    return "closed";
  }
  if (row.responseStatus === "QUOTED") return "quoted";
  if (row.quotationCount > 0) return "quoted";
  return row.canRespond ? "to-quote" : "closed";
}

/** Where a live row sits inside the To quote tab. */
function groupOf(row: VendorInboxRow, now: number): Group {
  const diff = deadlineValue(row) - now;
  if (diff < 48 * HOUR) return "soon";
  if (diff <= 7 * DAY) return "week";
  return "later";
}

function deadlineValue(row: VendorInboxRow): number {
  const value = new Date(row.submissionDeadline).getTime();
  return Number.isNaN(value) ? Number.MAX_SAFE_INTEGER : value;
}

function respondByValue(row: VendorInboxRow): number {
  if (!row.respondBy) return Number.MAX_SAFE_INTEGER;
  const value = new Date(row.respondBy).getTime();
  return Number.isNaN(value) ? Number.MAX_SAFE_INTEGER : value;
}

function compareRows(a: VendorInboxRow, b: VendorInboxRow, sort: SortKey): number {
  if (sort === "counter") {
    // Counter-offers needing a response float to the top, soonest response first.
    if (a.counterOffer !== b.counterOffer) return a.counterOffer ? -1 : 1;
    if (a.counterOffer) return respondByValue(a) - respondByValue(b);
    return deadlineValue(a) - deadlineValue(b);
  }
  if (sort === "biggest") {
    return (
      b.capacityT - a.capacityT ||
      b.quantity - a.quantity ||
      deadlineValue(a) - deadlineValue(b)
    );
  }
  if (sort === "newest") {
    // Recipient rows carry no received-at timestamp; the RFQ number is the
    // closest stable proxy for arrival order. Deadlines break ties.
    const byNumber = b.rfqNumber.localeCompare(a.rfqNumber, undefined, { numeric: true });
    return byNumber !== 0 ? byNumber : deadlineValue(a) - deadlineValue(b);
  }
  return deadlineValue(a) - deadlineValue(b);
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

/** "Wed 18 Nov, 9:05 am" — the deadline in the reader's local time. */
function formatExact(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "No deadline";

  const day = date
    .toLocaleDateString("en-GB", {
      weekday: "short",
      day: "numeric",
      month: "short",
    })
    .replace(/,/g, "");
  const time = date
    .toLocaleTimeString("en-GB", {
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    })
    .replace(/\u202f/g, " ")
    .toLowerCase();

  return `${day}, ${time}`;
}

function timeUntil(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / MINUTE));
  if (minutes < 60) return plural(minutes, "minute");

  const hours = Math.round(ms / HOUR);
  if (hours < 24) return plural(hours, "hour");

  const days = Math.round(ms / DAY);
  if (days < 60) return plural(days, "day");

  return plural(Math.round(days / 30), "month");
}

function timeAgo(ms: number): string {
  const minutes = Math.floor(ms / MINUTE);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${plural(minutes, "minute")} ago`;

  const hours = Math.floor(ms / HOUR);
  if (hours < 24) return `${plural(hours, "hour")} ago`;

  const days = Math.floor(ms / DAY);
  if (days < 60) return `${plural(days, "day")} ago`;

  return `${plural(Math.floor(days / 30), "month")} ago`;
}

function countdownFor(
  row: VendorInboxRow,
  now: number,
  closed: boolean,
): { text: string; tone: "closed" | "soon" | "normal" } {
  const deadline = new Date(row.submissionDeadline).getTime();
  if (Number.isNaN(deadline)) {
    return { text: closed ? "Closed" : "No deadline", tone: closed ? "closed" : "normal" };
  }

  const diff = deadline - now;
  if (diff <= 0) return { text: `Closed ${timeAgo(-diff)}`, tone: "closed" };
  if (closed) return { text: "Closed", tone: "closed" };

  return {
    text: `Closes in ${timeUntil(diff)}`,
    tone: diff < 48 * HOUR ? "soon" : "normal",
  };
}

function quoteLine(row: VendorInboxRow, bucket: Bucket): string {
  if (bucket === "closed") {
    if (row.rfqStatus === "CANCELLED") return "SML cancelled this job.";
    if (row.rfqStatus === "FINALISED") return "Finalised. You can no longer quote.";
    return "Closed. You can no longer quote.";
  }
  if (row.quotationCount === 0) return "No quote yet";

  const amount =
    row.latestQuotationTotal !== null ? formatInr(row.latestQuotationTotal, 0) : null;

  if (row.quotationCount < row.quantity) {
    const cranes = row.quantity === 1 ? "crane" : "cranes";
    return `You quoted ${row.quotationCount} of ${row.quantity} ${cranes}${
      amount ? ` · ${amount}` : ""
    }`;
  }

  return amount ? `Quoted · ${amount}` : "Quoted";
}

function primaryLabel(row: VendorInboxRow): string {
  if (row.counterOffer) return "Respond to counter-offer";
  if (row.quotationCount === 0) return "Send quote";
  if (row.quotationCount < row.quantity) return "Quote the other crane";
  return "Edit quote";
}

function emptyMessage(tab: Tab): string {
  switch (tab) {
    case "to-quote":
      return "You're all caught up. New RFQs from SML appear here.";
    case "quoted":
      return "No quotes sent yet. Jobs you quote appear here.";
    case "closed":
      return "No closed RFQs yet.";
    default:
      return "Nothing has been sent to your company yet.";
  }
}

export function VendorRfqIndexPage() {
  const { theme } = useTheme();
  const routeSearch = useSearch({ strict: false }) as InboxSearch;
  const navigate = useNavigate();

  // An unrecognised ?response= (a hand-edited URL, an old bookmark) falls back
  // to To quote rather than rendering an empty screen for a tab that no longer
  // exists.
  const tab = parseTab(routeSearch.response);
  const search = routeSearch.q?.trim() ?? "";

  const [searchInput, setSearchInput] = useState(search);
  const [sort, setSort] = useState<SortKey>("closing");

  // One live field: typing settles into the URL after 250 ms, and the fetch
  // below is never repeated for a search.
  useEffect(() => {
    const nextQuery = searchInput.trim();
    if (nextQuery === search) return;

    const timer = window.setTimeout(() => {
      void navigate({
        to: "/app/rfqs",
        replace: true,
        search: {
          delivery: routeSearch.delivery,
          response: tab === "to-quote" ? undefined : tab,
          q: nextQuery || undefined,
        },
      });
    }, 250);

    return () => window.clearTimeout(timer);
  }, [searchInput, search, tab, routeSearch.delivery, navigate]);

  // Clear, Back and a hand-edited URL all change ?q=; mirror that into the
  // field. Only react to the URL changing, or each keystroke would be erased.
  useEffect(() => {
    setSearchInput((current) => (current.trim() === search ? current : search));
  }, [search]);

  const rfqs = useQuery({
    queryKey: ["vendor-rfqs", "inbox"],
    queryFn: () => listVendorRfqs({}),
  });

  const rows = rfqs.data?.rfqs ?? [];

  const counts = useMemo(() => {
    const next: Record<Bucket, number> = {
      "to-quote": 0,
      quoted: 0,
      closed: 0,
    };
    for (const row of rows) next[tabOf(row)] += 1;
    return next;
  }, [rows]);

  const visible = useMemo(() => {
    const needle = search.toLowerCase();
    return rows
      .filter((row) => {
        if (tab !== "all" && tabOf(row) !== tab) return false;
        if (!needle) return true;
        return [row.rfqNumber, row.siteLocation, row.siteStateName, row.craneTypeName].some(
          (value) => value.toLowerCase().includes(needle),
        );
      })
      .sort((a, b) => compareRows(a, b, sort));
  }, [rows, tab, search, sort]);

  const now = Date.now();
  const grouped =
    tab === "to-quote"
      ? GROUPS.map((group) => ({
          ...group,
          rows: visible.filter((row) => groupOf(row, now) === group.value),
        })).filter((group) => group.rows.length > 0)
      : null;

  function changeTab(next: Tab) {
    void navigate({
      to: "/app/rfqs",
      replace: true,
      search: {
        delivery: routeSearch.delivery,
        response: next === "to-quote" ? undefined : next,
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
        response: tab === "to-quote" ? undefined : tab,
      },
    });
  }

  return (
    <div className={enquiryPageClass(theme, "flex h-[calc(100dvh-49px)]")}>
      <section className="enq-card flex min-w-0 flex-1 flex-col overflow-hidden">
        <header className="shrink-0 border-b border-ink-800 bg-ink-900 px-5 pt-4 pb-3 sm:px-6">
          <PageBackButton className="text-slate-400 hover:text-white" />

          <div className="mt-3">
            <h1 className="enq-serif text-[26px] leading-tight font-semibold text-white">
              My RFQs
            </h1>
            <p className="mt-1 text-[14px] text-slate-500">
              Jobs SML has asked you to quote for.
            </p>
          </div>

          <nav
            aria-label="RFQ views"
            className="mt-4 -mx-1 flex gap-5 overflow-x-auto border-b border-ink-800 px-1"
          >
            {TABS.map((option) => {
              const active = option.value === tab;
              const count = option.value === "all" ? rows.length : counts[option.value];

              return (
                <button
                  key={option.value}
                  type="button"
                  aria-current={active ? "true" : undefined}
                  onClick={() => changeTab(option.value)}
                  className={cn(
                    "shrink-0 border-b-2 pt-1 pb-2.5 text-[14px] leading-5 whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent-500",
                    active
                      ? "-mb-px border-accent-500 text-white"
                      : "border-transparent text-slate-500 hover:text-slate-300",
                  )}
                >
                  {option.label}
                  {rfqs.data ? (
                    <span
                      className={cn(
                        "ml-1.5 text-[13px] tabular-nums",
                        active ? "text-slate-400" : "text-slate-600",
                      )}
                    >
                      {count}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </nav>

          <div className="mt-3 flex flex-wrap items-end gap-3">
            <div className="flex min-w-[240px] flex-1 flex-col gap-1">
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
                  placeholder="RFQ number, city or crane type"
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
          </div>
        </header>

        <div className="min-h-0 flex-1 overflow-auto">
          {rfqs.isLoading ? (
            <RfqSkeletons />
          ) : rfqs.error ? (
            <div className="mx-auto max-w-xl p-6">
              <p className="text-[16px] font-medium text-white">Could not load your RFQs.</p>
              <p className="mt-1 text-[14px] text-slate-500">
                {(rfqs.error as Error).message}
              </p>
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
                  {emptyMessage(tab)}
                </p>
              )}
            </div>
          ) : grouped ? (
            <div>
              {grouped.map((group) => (
                <section key={group.value} className="border-b border-ink-800 last:border-b-0">
                  <div className="flex items-center justify-between bg-ink-850/40 px-5 py-2.5">
                    <h2 className="enq-label">{group.label}</h2>
                    <span className="text-[13px] text-slate-500 tabular-nums">
                      {group.rows.length}
                    </span>
                  </div>
                  <ul className="divide-y divide-ink-800">
                    {group.rows.map((row) => (
                      <li key={row.recipientId}>
                        <RfqCard row={row} bucket={tabOf(row)} now={now} />
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          ) : (
            <ul className="divide-y divide-ink-800">
              {visible.map((row) => (
                <li key={row.recipientId}>
                  <RfqCard row={row} bucket={tabOf(row)} now={now} />
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>
    </div>
  );

}

function RfqCard({
  row,
  bucket,
  now,
}: {
  row: VendorInboxRow;
  bucket: Bucket;
  now: number;
}) {
  const closed = bucket === "closed";
  const countdown = countdownFor(row, now, closed);
  // `canRespond` is the server's answer for an unanswered enquiry, so a quoted
  // row reports false even while its deadline is open. Quoted and To quote are
  // therefore the live tabs; only Closed loses the action.
  const live = bucket === "to-quote" || bucket === "quoted";

  return (
    <article className="px-5 py-4 transition-colors hover:bg-ink-850/60">
      <Link
        to="/app/rfqs/$rfqId"
        params={{ rfqId: row.rfqId }}
        className="block focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-500"
      >
        <div className="flex flex-wrap items-start justify-between gap-x-8 gap-y-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-[17px] leading-6 font-semibold text-white">
                {row.craneTypeName} · {row.capacityT} t × {row.quantity}
              </h3>
              {row.unread ? <Badge tone="blue">New</Badge> : null}
              {row.counterOffer ? <Badge tone="amber">Counter-offer received</Badge> : null}
            </div>
            <p className="mt-1 text-[14px] leading-5 text-slate-500">
              {row.rfqNumber} · {placeOf(row)}
            </p>
            <p className="mt-0.5 text-[14px] leading-5 text-slate-600">{neededLine(row)}</p>
            {row.counterOffer && row.respondBy ? (
              <p className="mt-1 text-[13px] leading-5 text-amber-600">
                Respond by {formatExact(row.respondBy)}
              </p>
            ) : null}
            {row.reminderCount > 0 ? (
              <p className="mt-1 text-[13px] leading-5 text-slate-500">
                SML sent {plural(row.reminderCount, "reminder")}
              </p>
            ) : null}
            <p className="mt-2 text-[14px] leading-5 text-slate-300">{quoteLine(row, bucket)}</p>
          </div>

          <div className="min-w-[180px] sm:text-right">
            <StatusPill tone={vendorStatusTone(row, bucket)}>
              {vendorStatusLabel(bucket)}
            </StatusPill>
            <p
              className={cn(
                "mt-2 text-[15px] font-medium",
                countdown.tone === "closed"
                  ? "text-red-600"
                  : countdown.tone === "soon"
                    ? "text-amber-600"
                    : "text-white",
              )}
            >
              {countdown.text}
            </p>
            <p className="mt-0.5 text-[13px] leading-5 text-slate-500">
              {formatExact(row.submissionDeadline)}
            </p>
            <span className="mt-3 inline-flex items-center gap-1 text-[14px] font-medium text-accent-400">
              {live ? primaryLabel(row) : "View details"}
              <ArrowRight className="size-3.5" aria-hidden />
            </span>
          </div>
        </div>
      </Link>
    </article>
  );
}

function vendorStatusLabel(bucket: Bucket): string {
  switch (bucket) {
    case "to-quote":
      return "To quote";
    case "quoted":
      return "Quoted";
    default:
      return "Closed";
  }
}

function vendorStatusTone(row: VendorInboxRow, bucket: Bucket): StatusPillTone {
  if (row.counterOffer && bucket === "to-quote") return "amber";
  switch (bucket) {
    case "to-quote":
      return "blue";
    case "quoted":
      return "emerald";
    default:
      return "muted";
  }
}

function RfqSkeletons() {
  return (
    <div aria-hidden className="divide-y divide-ink-800">
      {[0, 1, 2].map((index) => (
        <div
          key={index}
          className="flex animate-pulse items-start gap-8 px-5 py-4 motion-reduce:animate-none"
        >
          <div className="min-w-0 flex-1 space-y-2">
            <div className="h-3.5 w-52 max-w-full rounded bg-ink-800" />
            <div className="h-3 w-40 max-w-full rounded bg-ink-800" />
            <div className="h-3 w-64 max-w-full rounded bg-ink-800" />
          </div>
          <div className="hidden w-44 space-y-2 sm:block">
            <div className="h-5 w-24 rounded bg-ink-800" />
            <div className="h-3 w-32 rounded bg-ink-800" />
          </div>
        </div>
      ))}
    </div>
  );
}
