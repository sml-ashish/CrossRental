import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { Link, useNavigate, useRouterState, useSearch } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  CalendarDays,
  ChevronDown,
  ChevronsUpDown,
  CircleAlert,
  Download,
  Inbox,
  ListFilter,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  X,
} from "lucide-react";
import {
  getEnquiry,
  getEnquirySummary,
  lineStatusDot,
  lineStatusOf,
  listEnquiries,
  type EnquiryLine,
  type EnquiryListRow,
  type EnquiryOverallStatus,
} from "@/lib/enquiries";
import { Alert } from "@/components/ui/alert";
import { DateInput } from "@/components/ui/form";
import { PageBackButton } from "@/components/ui/page-back-button";
import { CreateRfqWizard } from "@/components/create-rfq-wizard";
import { EnquiryBulkUpload } from "@/components/enquiry-bulk-upload";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/cn";
import {
  craneTypeLabel,
  formatCapacityT,
  formatDate,
  formatDateShort,
  formatDateTime,
  formatItemLabel,
  formatMinCapacityT,
  titleCase,
} from "@/lib/format";
import { siteLine } from "@/lib/enquiryDetail";
import { useAuth } from "@/lib/auth";
import { useTheme } from "@/lib/theme";
import { enquiryPageClass } from "@/lib/enquiryLayout";

/**
 * The enquiry list: one clean card, one dense table.
 *
 *   - Toolbar: logged-date range and status switch on the left; search,
 *     Export, Filter and New enquiry on the right.
 *   - Table: one line per enquiry, every column sortable, a soft status badge,
 *     and a ⋯ menu per row. "Load more" grows the list in place.
 *   - Clicking a row opens the docked preview, so reading never costs a
 *     navigation. Up/Down walk rows, Enter previews, Esc closes, "/" searches.
 *
 * Status is the server's roll-up of the lines and is never edited here. Every
 * filter, the sort and the selected row live in the URL so a view can be shared.
 */

// ---------------------------------------------------------------------------
// vocabulary
// ---------------------------------------------------------------------------

type Tab = "all" | EnquiryOverallStatus;
type SortKey = "enquiry" | "site" | "status" | "start" | "age" | "activity" | "logged";
type SortDir = "asc" | "desc";
type Range = "all" | "today" | "7d" | "30d" | "month" | "custom";

const PAGE_SIZE = 20;

const STATUS_LABEL: Record<EnquiryOverallStatus, string> = {
  RECEIVED_PENDING_SOURCING: "Sourcing pending",
  PARTIALLY_QUOTED: "Partially quoted",
  PARTIALLY_FINALISED: "Partially finalised",
  FULLY_FINALISED: "Fully finalised",
  LOST: "Lost",
};

/** Short words for the status switch, so it fits on one line. */
const TAB_LABEL: Record<Tab, string> = {
  all: "All",
  RECEIVED_PENDING_SOURCING: "Pending",
  PARTIALLY_QUOTED: "Quoted",
  PARTIALLY_FINALISED: "Part-finalised",
  FULLY_FINALISED: "Finalised",
  LOST: "Lost",
};

const TAB_HELP: Record<Tab, string> = {
  all: "Every enquiry that is not lost.",
  RECEIVED_PENDING_SOURCING: "No line has a quote or a chosen vendor yet.",
  PARTIALLY_QUOTED: "At least one line has quotes, but no vendor is finalised yet.",
  PARTIALLY_FINALISED: "Some lines are done, but other lines still need work.",
  FULLY_FINALISED: "Every live line has a chosen outcome. No action needed.",
  LOST: "Every line ended without a booking.",
};

const STATUS_ORDER: EnquiryOverallStatus[] = [
  "RECEIVED_PENDING_SOURCING",
  "PARTIALLY_QUOTED",
  "PARTIALLY_FINALISED",
  "FULLY_FINALISED",
  "LOST",
];

const RANGE_LABEL: Record<Range, string> = {
  all: "All time",
  today: "Today",
  "7d": "Last 7 days",
  "30d": "Last 30 days",
  month: "This month",
  custom: "Custom range",
};

const EMPTY_HINT: Record<Tab, string> = {
  all: "Raise a requirement and it will appear here.",
  RECEIVED_PENDING_SOURCING: "No enquiries are waiting for sourcing.",
  PARTIALLY_QUOTED: "No enquiries have quotes waiting to be reviewed.",
  PARTIALLY_FINALISED: "No enquiries are partly finalised.",
  FULLY_FINALISED: "No enquiries are fully finalised yet.",
  LOST: "No lost enquiries yet.",
};

function isTab(value: unknown): value is Tab {
  return value === "all" || STATUS_ORDER.includes(value as EnquiryOverallStatus);
}

function isSortKey(value: unknown): value is SortKey {
  return ["enquiry", "site", "status", "start", "age", "activity", "logged"].includes(
    value as string,
  );
}

function isRange(value: unknown): value is Range {
  return ["all", "today", "7d", "30d", "month", "custom"].includes(value as string);
}

function dateFromSearch(value: unknown): string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : "";
}

/** Old shared links still land on the nearest real status. */
function tabFromSearch(value: unknown): Tab {
  if (value === "no-quotes" || value === "pending" || value === "awaiting") {
    return "RECEIVED_PENDING_SOURCING";
  }
  if (value === "quotes") return "PARTIALLY_QUOTED";
  if (value === "done" || value === "finalised") return "FULLY_FINALISED";
  if (value === "closed" || value === "lost") return "LOST";
  return isTab(value) ? value : "all";
}

function rowInTab(row: EnquiryListRow, tab: Tab): boolean {
  return tab === "all" ? row.overallStatus !== "LOST" : row.overallStatus === tab;
}

/** Soft status badge colours: tinted background, darker text of the same hue. */
const STATUS_BADGE: Record<EnquiryOverallStatus, string> = {
  RECEIVED_PENDING_SOURCING: "bg-amber-500/12 text-amber-700",
  PARTIALLY_QUOTED: "bg-sky-500/12 text-sky-700",
  PARTIALLY_FINALISED: "bg-violet-500/12 text-violet-700",
  FULLY_FINALISED: "bg-emerald-500/12 text-emerald-700",
  LOST: "bg-slate-500/12 text-slate-600",
};

/** A line's next action. Cancelled lines are finished. */
function lineAction(line: EnquiryLine): { label: string; kind: "rfq" | "view-rfq" } | null {
  if (lineStatusOf(line) === "Cancelled") return null;
  if (line.rfqId) return { label: "Open RFQ", kind: "view-rfq" };
  return { label: "Send RFQ", kind: "rfq" };
}

// ---------------------------------------------------------------------------
// dates
// ---------------------------------------------------------------------------

function dateOnly(value: string | null): string | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10);
}

/** A local calendar day as YYYY-MM-DD, for the API's date filters. */
function isoDay(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function rangeDates(range: Range, from: string, to: string): { from: string; to: string } {
  const today = new Date();
  const back = (days: number) => {
    const date = new Date(today);
    date.setDate(date.getDate() - days);
    return isoDay(date);
  };
  switch (range) {
    case "today":
      return { from: isoDay(today), to: isoDay(today) };
    case "7d":
      return { from: back(6), to: isoDay(today) };
    case "30d":
      return { from: back(29), to: isoDay(today) };
    case "month":
      return { from: isoDay(new Date(today.getFullYear(), today.getMonth(), 1)), to: isoDay(today) };
    case "custom":
      return { from, to };
    default:
      return { from: "", to: "" };
  }
}

function startsByDate(row: EnquiryListRow, date: string): boolean {
  const start = dateOnly(row.startDate);
  return start !== null && start <= date;
}

function shortDate(value: string | null): string {
  return formatDateShort(value);
}

function fullDate(value: string | null): string {
  return formatDate(value);
}

function rangeButtonLabel(from: string, to: string): string {
  if (!from && !to) return "Any date";
  if (from && to) return `${formatDate(from)} – ${formatDate(to)}`;
  return from ? `From ${formatDate(from)}` : `Up to ${formatDate(to)}`;
}

function daysUntil(value: string | null): number | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const target = new Date(date);
  target.setHours(0, 0, 0, 0);
  return Math.round((target.getTime() - start.getTime()) / 86_400_000);
}

function relativeTime(value: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  const minutes = Math.round((Date.now() - date.getTime()) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 14) return `${days}d ago`;
  return shortDate(value);
}

function durationLabel(line: EnquiryLine): string {
  if (!line.durationValue || !line.durationUnit) return "Duration not set";
  const unit = line.durationUnit === "MONTHS" ? "month" : "day";
  const value = line.durationValue === 1 ? unit : `${unit}s`;
  return `${line.durationValue} ${value}`;
}

/** Last day on hire: the start plus the duration. */
function endDateOf(line: EnquiryLine): string | null {
  if (!line.requiredStartDate || !line.durationValue || !line.durationUnit) return null;
  const date = new Date(line.requiredStartDate);
  if (Number.isNaN(date.getTime())) return null;
  if (line.durationUnit === "MONTHS") date.setMonth(date.getMonth() + line.durationValue);
  else date.setDate(date.getDate() + line.durationValue - 1);
  return date.toISOString();
}

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() =>
    typeof window === "undefined" ? false : window.matchMedia(query).matches,
  );
  useEffect(() => {
    const list = window.matchMedia(query);
    const onChange = () => setMatches(list.matches);
    onChange();
    list.addEventListener("change", onChange);
    return () => list.removeEventListener("change", onChange);
  }, [query]);
  return matches;
}

// ---------------------------------------------------------------------------
// row facts
// ---------------------------------------------------------------------------

/** An unsourced start within this many days (or already passed) glows red in the Start date column. */
const SOON_DAYS = 7;

type Urgency = { tone: "late" | "soon"; short: string; long: string };

/** Start-date urgency for an active enquiry that still has unsourced lines. */
function urgencyOf(row: EnquiryListRow): Urgency | null {
  if (
    row.overallStatus === "LOST" ||
    row.overallStatus === "FULLY_FINALISED" ||
    row.sourcedPercent >= 100
  ) {
    return null;
  }
  const days = daysUntil(row.nextUnsourcedStart);
  if (days === null) return null;
  if (days < 0) {
    const ago = -days;
    return {
      tone: "late",
      short: `${ago}d overdue`,
      long: `Start date passed ${ago} ${ago === 1 ? "day" : "days"} ago`,
    };
  }
  if (days === 0) return { tone: "soon", short: "Today", long: "Starts today" };
  if (days <= SOON_DAYS) {
    return {
      tone: "soon",
      short: `in ${days}d`,
      long: `Starts in ${days} ${days === 1 ? "day" : "days"}`,
    };
  }
  return null;
}

function siteOf(row: { shipToCity: string; siteStateName: string | null }): string {
  const city = titleCase(row.shipToCity);
  const state = row.siteStateName ? titleCase(row.siteStateName) : "";
  if (!state || city.toLowerCase().includes(state.toLowerCase())) return city;
  return `${city}, ${state}`;
}

function requirementGroups(row: EnquiryListRow): string[] {
  return (row.requirement ?? []).map((group) => {
    const type = group.craneTypeName ? craneTypeLabel(group.craneTypeName) : "Crane";
    const capacity = group.capacityT !== null ? ` ${formatCapacityT(group.capacityT)}` : "";
    return `${group.count > 1 ? `${group.count}× ` : ""}${type}${capacity}`;
  });
}

/** Days since logging. Closed rows keep a grey number. */
function ageOf(row: EnquiryListRow): { days: number; tone: "fresh" | "closed" } | null {
  const days = daysUntil(row.enquiryDate);
  if (days === null) return null;
  const age = Math.max(0, -days);
  if (row.overallStatus === "FULLY_FINALISED" || row.overallStatus === "LOST") {
    return { days: age, tone: "closed" };
  }
  return { days: age, tone: "fresh" };
}

/** Audit actions in the words a salesperson uses. */
const ACTIVITY_LABEL: Record<string, Record<string, string>> = {
  enquiry: { create: "Enquiry logged", update: "Enquiry edited", mark_lost: "Marked lost" },
  enquiry_line: {
    create: "Line added",
    update: "Line edited",
    mark_lost: "Line marked lost",
    internal_check_unavailable: "Own fleet unavailable",
  },
  rfq: {
    create: "RFQ drafted",
    update: "RFQ edited",
    send: "RFQ sent to vendors",
    cancel: "RFQ cancelled",
    viewed: "Vendor viewed RFQ",
    confirm_site_pin: "Site pin confirmed",
  },
  quotation: {
    submit: "Quote received",
    submitted: "Quote received",
    inbound_capture: "Quote captured from reply",
    revise: "Quote revised",
    withdraw: "Quote withdrawn",
    mark: "Quote reviewed",
    award: "Vendor awarded",
    mark_lost: "Quote marked lost",
  },
  quote_thread: {
    send_quote: "Vendor quoted",
    update_offer: "Quote updated",
    counter: "Counter sent",
    edit_counter: "Counter updated",
    log_vendor_offer: "Vendor offer logged by SML",
    accept_counter: "Counter accepted",
    reject: "Quote rejected",
    withdraw: "Quote withdrawn",
    decline: "Quote declined",
    close: "Quote closed",
  },
};

function activityOf(row: EnquiryListRow): { label: string; by: string | null; at: string } {
  const event = row.lastActivity;
  if (!event) return { label: "Updated", by: null, at: row.updatedAt };
  let label =
    ACTIVITY_LABEL[event.entity]?.[event.action] ?? titleCase(event.action.replaceAll("_", " "));
  // A counter names whose side sent it: both SML and the vendor can counter.
  if (event.entity === "quote_thread" && event.action === "counter") {
    label = event.actorRole === "vendor_user" ? "Vendor countered" : "SML countered";
  }
  // Audit rows store an email when the user has no full name; show the name part.
  const by = event.actorName ? (event.actorName.split("@")[0] ?? event.actorName) : null;
  return { label, by, at: event.at };
}

// ---------------------------------------------------------------------------
// sorting and export
// ---------------------------------------------------------------------------

function sortValue(row: EnquiryListRow, key: SortKey): string | number {
  switch (key) {
    case "enquiry":
      return row.enquiryNo;
    case "site":
      return siteOf(row).toLowerCase();
    case "status":
      return STATUS_ORDER.indexOf(row.overallStatus);
    case "start":
      return row.startDate ? new Date(row.startDate).getTime() : Number.POSITIVE_INFINITY;
    case "age":
      return -(new Date(row.enquiryDate).getTime() || 0);
    case "activity":
      return new Date(activityOf(row).at).getTime() || 0;
    default:
      return new Date(row.enquiryDate).getTime() || 0;
  }
}

/** The direction a column sorts in on its first click. */
const FIRST_DIR: Record<SortKey, SortDir> = {
  enquiry: "desc",
  site: "asc",
  status: "asc",
  start: "asc",
  age: "desc",
  activity: "desc",
  logged: "desc",
};

function csvCell(value: string | number): string {
  const text = String(value);
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function exportCsv(rows: EnquiryListRow[]) {
  const header = [
    "Enquiry no",
    "City",
    "State",
    "Project",
    "Requirement",
    "Cranes",
    "Sourced",
    "Status",
    "First start",
    "Days open",
    "Last activity",
    "Last activity at",
    "Logged",
  ];
  const lines = rows.map((row) => {
    const activity = activityOf(row);
    return [
      row.enquiryNo,
      titleCase(row.shipToCity),
      row.siteStateName ? titleCase(row.siteStateName) : "",
      row.project ?? "",
      requirementGroups(row).join("; "),
      row.craneCount,
      row.sourcedCranes,
      STATUS_LABEL[row.overallStatus],
      dateOnly(row.startDate) ?? "",
      ageOf(row)?.days ?? "",
      activity.label + (activity.by ? ` (${activity.by})` : ""),
      formatDateTime(activity.at),
      dateOnly(row.enquiryDate) ?? "",
    ]
      .map(csvCell)
      .join(",");
  });
  const blob = new Blob([[header.join(","), ...lines].join("\n")], {
    type: "text/csv;charset=utf-8",
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `enquiries-${isoDay(new Date())}.csv`;
  link.click();
  URL.revokeObjectURL(url);
}

// ---------------------------------------------------------------------------
// small components
// ---------------------------------------------------------------------------

function StatusBadge({ status }: { status: EnquiryOverallStatus }) {
  return (
    <span
      className={cn(
        "inline-flex max-w-full items-center rounded-md px-2 py-0.5 text-[13px] font-medium whitespace-nowrap 2xl:text-[14px]",
        STATUS_BADGE[status],
      )}
    >
      <span className="truncate">{STATUS_LABEL[status]}</span>
    </span>
  );
}

/** The preview pane's status: the same badge. */
function ObjectStatus({ status }: { status: EnquiryOverallStatus }) {
  return <StatusBadge status={status} />;
}

function SortHead({
  label,
  sortKey,
  sort,
  dir,
  onSort,
  className,
}: {
  label: string;
  sortKey: SortKey;
  sort: SortKey;
  dir: SortDir;
  onSort: (key: SortKey) => void;
  className?: string;
}) {
  const active = sort === sortKey;
  const Icon = !active ? ChevronsUpDown : dir === "desc" ? ArrowDown : ArrowUp;
  return (
    <th
      scope="col"
      aria-sort={active ? (dir === "desc" ? "descending" : "ascending") : "none"}
      className={cn("overflow-hidden p-0 text-left font-normal", className)}
    >
      <button
        type="button"
        onClick={() => onSort(sortKey)}
        title={
          active
            ? `Sorted by ${label.toLowerCase()} (${dir === "desc" ? "descending" : "ascending"}). Click to reverse.`
            : `Sort by ${label.toLowerCase()}`
        }
        className={cn(
          "inline-flex w-full items-center gap-1 px-3 py-2.5 text-left text-[13px] font-medium tracking-[0.06em] whitespace-nowrap uppercase transition-colors hover:text-white focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent-500 2xl:text-[14px]",
          active ? "text-white" : "text-slate-500",
        )}
      >
        <span className="truncate">{label}</span>
        <Icon className={cn("size-3 shrink-0", !active && "opacity-60")} aria-hidden />
      </button>
    </th>
  );
}

const TOOL_BUTTON =
  "inline-flex h-8 items-center gap-1.5 rounded-md border border-ink-800 bg-ink-900 px-2.5 text-[14px] font-medium text-slate-700 transition-colors hover:border-ink-700 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-500 2xl:h-9 2xl:text-[15px]";

/** Filter panel: one label style and one field size, so every row lines up. */
const FILTER_LABEL = "block text-[13px] font-medium text-slate-600 2xl:text-[14px]";
const FILTER_FIELD =
  "field-input block h-9 w-full px-3 py-0 text-[14px] leading-9 font-normal 2xl:text-[15px]";

const TD = "overflow-hidden px-3 py-4 align-middle leading-6 text-ellipsis whitespace-nowrap 2xl:py-[18px]";

// ---------------------------------------------------------------------------
// page
// ---------------------------------------------------------------------------

export function EnquiryIndexPage() {
  const { user } = useAuth();
  const { theme } = useTheme();
  const navigate = useNavigate();
  const routeSearch = useSearch({ strict: false }) as Record<string, unknown>;
  const pathname = useRouterState({ select: (state) => state.location.pathname });

  const canCreate = user?.role === "sales_user" || user?.role === "admin_user";

  const [tab, setTab] = useState<Tab>(() => tabFromSearch(routeSearch.tab));
  const [sort, setSort] = useState<SortKey>(() =>
    isSortKey(routeSearch.sort) ? routeSearch.sort : "logged",
  );
  const [dir, setDir] = useState<SortDir>(() =>
    routeSearch.dir === "asc" || routeSearch.dir === "desc"
      ? routeSearch.dir
      : FIRST_DIR[isSortKey(routeSearch.sort) ? routeSearch.sort : "logged"],
  );
  const [searchInput, setSearchInput] = useState(() =>
    typeof routeSearch.q === "string" ? routeSearch.q : "",
  );
  const [search, setSearch] = useState(() =>
    typeof routeSearch.q === "string" ? routeSearch.q : "",
  );
  const [range, setRange] = useState<Range>(() => {
    if (isRange(routeSearch.range)) return routeSearch.range;
    return routeSearch.loggedFrom || routeSearch.loggedTo ? "custom" : "all";
  });
  const [customFrom, setCustomFrom] = useState(() => dateFromSearch(routeSearch.loggedFrom));
  const [customTo, setCustomTo] = useState(() => dateFromSearch(routeSearch.loggedTo));
  const [startBy, setStartBy] = useState(() =>
    dateFromSearch(routeSearch.startBy ?? routeSearch.startDate),
  );
  const [stateFilter, setStateFilter] = useState(() =>
    typeof routeSearch.state === "string" ? routeSearch.state : "",
  );
  const [craneFilter, setCraneFilter] = useState(() =>
    typeof routeSearch.crane === "string" ? routeSearch.crane : "",
  );
  const [selectedId, setSelectedId] = useState<string | null>(() =>
    typeof routeSearch.selected === "string" ? routeSearch.selected : null,
  );
  const [shown, setShown] = useState(PAGE_SIZE);
  const [rangeOpen, setRangeOpen] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  const [rfqLine, setRfqLine] = useState<EnquiryLine | null>(null);
  const tbodyRef = useRef<HTMLTableSectionElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const rangeRef = useRef<HTMLDivElement>(null);
  const filterRef = useRef<HTMLDivElement>(null);

  const logged = rangeDates(range, customFrom, customTo);

  // Typing should not fire a request per keystroke.
  useEffect(() => {
    if (searchInput === search) return;
    const timer = window.setTimeout(() => setSearch(searchInput.trim()), 220);
    return () => window.clearTimeout(timer);
  }, [searchInput, search]);

  // Any filter change starts the list from the top again.
  useEffect(() => {
    setShown(PAGE_SIZE);
  }, [tab, search, range, customFrom, customTo, startBy, stateFilter, craneFilter, sort, dir]);

  // Shareable view. `replace` keeps a filter change from filling the back stack.
  useEffect(() => {
    void navigate({
      to: pathname,
      search: {
        ...(tab === "all" ? {} : { tab }),
        ...(search ? { q: search } : {}),
        ...(range === "all" ? {} : { range }),
        ...(range === "custom" && customFrom ? { loggedFrom: customFrom } : {}),
        ...(range === "custom" && customTo ? { loggedTo: customTo } : {}),
        ...(startBy ? { startBy } : {}),
        ...(stateFilter ? { state: stateFilter } : {}),
        ...(craneFilter ? { crane: craneFilter } : {}),
        ...(sort === "logged" && dir === "desc" ? {} : { sort, dir }),
        ...(selectedId ? { selected: selectedId } : {}),
      },
      replace: true,
    });
  }, [
    tab,
    search,
    range,
    customFrom,
    customTo,
    startBy,
    stateFilter,
    craneFilter,
    sort,
    dir,
    selectedId,
    navigate,
    pathname,
  ]);

  // Escape closes popovers, then the preview; "/" jumps to search.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing =
        target?.tagName === "INPUT" || target?.tagName === "TEXTAREA" || target?.tagName === "SELECT";
      if (event.key === "Escape") {
        if (rangeOpen || filterOpen) {
          setRangeOpen(false);
          setFilterOpen(false);
        } else if (selectedId && !rfqLine) {
          setSelectedId(null);
        }
      }
      if (event.key === "/" && !typing && !rfqLine) {
        event.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selectedId, rfqLine, rangeOpen, filterOpen]);

  // Popovers close on an outside click.
  useEffect(() => {
    if (!rangeOpen && !filterOpen) return;
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (rangeOpen && !rangeRef.current?.contains(target)) setRangeOpen(false);
      if (filterOpen && !filterRef.current?.contains(target)) setFilterOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [rangeOpen, filterOpen]);

  const summary = useQuery({
    queryKey: ["enquiries", "summary"],
    queryFn: getEnquirySummary,
  });

  const list = useQuery({
    queryKey: ["enquiries", "list", "ALL", search, logged.from, logged.to],
    queryFn: () =>
      listEnquiries({
        ...(search ? { search } : {}),
        ...(logged.from ? { from: logged.from } : {}),
        ...(logged.to ? { to: logged.to } : {}),
      }),
    placeholderData: (previous) => previous,
  });

  const allRows = useMemo(() => list.data?.enquiries ?? [], [list.data]);

  // Filter choices come from the data itself, so nothing is offered that
  // would return an empty table.
  const stateOptions = useMemo(
    () =>
      [...new Set(allRows.map((row) => row.siteStateName).filter(Boolean) as string[])]
        .map((name) => titleCase(name))
        .sort(),
    [allRows],
  );
  const craneOptions = useMemo(
    () =>
      [
        ...new Set(
          allRows.flatMap((row) =>
            (row.requirement ?? []).map((group) => craneTypeLabel(group.craneTypeName)),
          ),
        ),
      ].sort(),
    [allRows],
  );

  // Search and logged range are applied by the server; the rest here, so the
  // status counts always agree with the table.
  const filteredRows = useMemo(
    () =>
      allRows.filter(
        (row) =>
          (!startBy || startsByDate(row, startBy)) &&
          (!stateFilter || titleCase(row.siteStateName ?? "") === stateFilter) &&
          (!craneFilter ||
            (row.requirement ?? []).some(
              (group) => craneTypeLabel(group.craneTypeName) === craneFilter,
            )),
      ),
    [allRows, startBy, stateFilter, craneFilter],
  );

  const tabCounts = useMemo(() => {
    const counts: Record<Tab, number> = {
      all: 0,
      RECEIVED_PENDING_SOURCING: 0,
      PARTIALLY_QUOTED: 0,
      PARTIALLY_FINALISED: 0,
      FULLY_FINALISED: 0,
      LOST: 0,
    };
    for (const row of filteredRows) {
      counts[row.overallStatus] += 1;
      if (row.overallStatus !== "LOST") counts.all += 1;
    }
    return counts;
  }, [filteredRows]);

  const rows = useMemo(() => {
    const inTab = filteredRows.filter((row) => rowInTab(row, tab));
    const sign = dir === "asc" ? 1 : -1;
    return [...inTab].sort((a, b) => {
      const left = sortValue(a, sort);
      const right = sortValue(b, sort);
      if (left < right) return -1 * sign;
      if (left > right) return 1 * sign;
      return 0;
    });
  }, [filteredRows, tab, sort, dir]);

  const visibleRows = rows.slice(0, shown);

  const detail = useQuery({
    queryKey: ["enquiries", "detail", selectedId],
    queryFn: () => getEnquiry(selectedId as string),
    enabled: Boolean(selectedId),
  });

  const counts = summary.data?.summary;
  const enquiry = detail.data?.enquiry ?? null;
  const selectedRow = allRows.find((row) => row.id === selectedId) ?? null;
  const extraFilters = [startBy, stateFilter, craneFilter].filter(Boolean).length;
  const narrowing = Boolean(search || range !== "all" || extraFilters);
  const activeFilters = tab !== "all" || narrowing || sort !== "logged" || dir !== "desc";
  const nothingAtAll = (counts?.total ?? 0) === 0;
  const previewOpen = Boolean(selectedId);
  // Laptop widths cannot fit eight columns beside the preview: keep the five that matter.
  const wide = useMediaQuery("(min-width: 1536px)");
  const compact = previewOpen && !wide;
  const listLoading = list.isPending;

  const onSort = (key: SortKey) => {
    if (sort === key) setDir(dir === "asc" ? "desc" : "asc");
    else {
      setSort(key);
      setDir(FIRST_DIR[key]);
    }
  };

  const clearFilters = () => {
    setTab("all");
    setSearch("");
    setSearchInput("");
    setRange("all");
    setCustomFrom("");
    setCustomTo("");
    setStartBy("");
    setStateFilter("");
    setCraneFilter("");
    setSort("logged");
    setDir("desc");
  };

  const stopRowClick = (event: ReactMouseEvent) => event.stopPropagation();
  const stopRowKey = (event: ReactKeyboardEvent<HTMLElement>) => event.stopPropagation();

  // Up/Down walk the table and keep the preview in step.
  const onRowKeyDown = (event: ReactKeyboardEvent<HTMLTableRowElement>, index: number) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      setSelectedId(visibleRows[index]?.id ?? null);
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const next = Math.min(
      Math.max(index + (event.key === "ArrowDown" ? 1 : -1), 0),
      visibleRows.length - 1,
    );
    const target = visibleRows[next];
    if (!target) return;
    if (previewOpen) setSelectedId(target.id);
    tbodyRef.current?.querySelector<HTMLTableRowElement>(`tr[data-row-id="${target.id}"]`)?.focus();
  };

  // -------------------------------------------------- preview: one line
  const renderLine = (line: EnquiryLine) => {
    const action = lineAction(line);
    const status = lineStatusOf(line);
    const done = status === "Booked" || status === "Cancelled";
    const lineDays = daysUntil(line.requiredStartDate);
    const late = !done && lineDays !== null && lineDays < 0;
    // Create RFQ and Open RFQ share one red button.
    const LINE_ACTION_CLASS =
      "inline-flex shrink-0 items-center gap-1 rounded-md border border-accent-600 bg-accent-500 px-2.5 py-1 text-[14px] 2xl:text-[16px] font-medium text-[#ffffff] shadow-sm transition-colors hover:bg-accent-600 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-500";

    return (
      <li key={line.id} className="border-b border-ink-800 px-5 py-3.5 last:border-b-0">
        <div className="flex items-start justify-between gap-3">
          <p className="min-w-0 text-[15px] 2xl:text-[17px] leading-snug font-semibold text-white">
            <span className="mr-1.5 font-mono text-[13px] 2xl:text-[14px] font-normal text-slate-500 tabular-nums">
              {formatItemLabel(line.lineNo)}
            </span>
            {craneTypeLabel(line.craneTypeName)},{" "}
            {line.capacityT !== null ? formatMinCapacityT(line.capacityT) : "capacity TBC"}
          </p>
          <span className="inline-flex shrink-0 items-center gap-1.5 text-[14px] 2xl:text-[16px] text-slate-700">
            <span className={cn("size-2 rounded-full", lineStatusDot(status))} aria-hidden />
            {status}
          </span>
        </div>
        {line.applicationDescription ? (
          <p className="mt-0.5 truncate text-[14px] 2xl:text-[16px] text-slate-500" title={line.applicationDescription}>
            {line.applicationDescription}
          </p>
        ) : null}
        <div className="mt-2 flex items-center justify-between gap-3">
          <p className={cn("text-[14px] 2xl:text-[16px]", late ? "font-medium text-red-700" : "text-slate-600")}>
            {line.requiredStartDate ? shortDate(line.requiredStartDate) : "Start TBC"}
            {endDateOf(line) ? <> → {shortDate(endDateOf(line))}</> : null}
            <span aria-hidden> · </span>
            {durationLabel(line)}
            {late ? " · start passed" : ""}
          </p>
          {action === null ? null : action.kind === "rfq" ? (
            <button
              type="button"
              onClick={() => {
                setRfqLine(line);
              }}
              disabled={late}
              className={cn(LINE_ACTION_CLASS, late && "cursor-not-allowed opacity-40 hover:bg-accent-500")}
              title={
                late
                  ? "The start date has passed — move it to today or later before raising an RFQ"
                  : `Raise an RFQ for ${formatItemLabel(line.lineNo)}`
              }
            >
              {action.label}
              <ArrowRight className="size-3.5" aria-hidden />
            </button>
          ) : (
            <Link
              to="/app/rfqs/$rfqId"
              params={{ rfqId: line.rfqId as string }}
              className={LINE_ACTION_CLASS}
              title={`Open the RFQ for ${formatItemLabel(line.lineNo)}`}
            >
              {action.label}
              <ArrowRight className="size-3.5" aria-hidden />
            </Link>
          )}
        </div>

        <p className="mt-2 text-[13px] text-slate-500 2xl:text-[14px]">
          {line.cancelledAt ? (
            <span className="text-red-700">Cancelled{line.cancelReason ? ` · ${line.cancelReason}` : ""}</span>
          ) : line.rfqNumber ? (
            <>
              <span className="font-mono text-slate-700">{line.rfqNumber}</span>
              {" · "}
              {line.quoteCount ?? 0} {(line.quoteCount ?? 0) === 1 ? "quote" : "quotes"}
            </>
          ) : (
            "No RFQ raised yet"
          )}
        </p>
      </li>
    );
  };

  const selectedUrgency = selectedRow ? urgencyOf(selectedRow) : null;

  return (
    <div className={enquiryPageClass(theme, "flex h-[calc(100dvh-var(--app-header-h))] gap-5 overflow-hidden font-[450]")}>
      {/* =========================================================== list */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* ---- page title */}
        <div className="mb-4 flex shrink-0 flex-wrap items-end justify-between gap-x-6 gap-y-3">
          <div className="min-w-0">
            <PageBackButton className="mb-1 text-slate-500 hover:text-white" />
            <h1 className="enq-serif text-[28px] leading-tight font-medium tracking-tight text-white 2xl:text-[32px]">
              Enquiries
            </h1>
          </div>

          {canCreate ? (
            <div className="flex items-center gap-2">
              <EnquiryBulkUpload triggerClassName="btn-secondary !py-2 !text-[15px] 2xl:!text-[16px]" />
              <Link
                to="/app/enquiries/new"
                title="Log a new crane enquiry"
                className="btn-primary btn-gradient !py-2 !text-[15px] 2xl:!text-[16px]"
              >
                <Plus className="size-4" aria-hidden />
                New enquiry
              </Link>
            </div>
          ) : null}
        </div>

        {/* ---- list (frameless: sits directly on the page, no card) */}
        <section className="flex min-h-0 flex-1 flex-col">
          {/* ---- toolbar */}
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {/* logged-date range */}
            <div ref={rangeRef} className="relative flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setRangeOpen(!rangeOpen);
                  setFilterOpen(false);
                }}
                aria-expanded={rangeOpen}
                aria-haspopup="dialog"
                className={TOOL_BUTTON}
                title="Filter by the date the enquiry was logged"
              >
                {RANGE_LABEL[range]}
                <ChevronDown className="size-3.5 text-slate-500" aria-hidden />
              </button>
              {rangeOpen ? (
                <div
                  role="dialog"
                  aria-label="Logged date"
                  className="absolute top-full left-0 z-30 mt-1.5 w-60 rounded-xl border border-ink-800 bg-ink-900 p-1.5 shadow-lg"
                >
                  {(Object.keys(RANGE_LABEL) as Range[]).map((value) => (
                    <button
                      key={value}
                      type="button"
                      onClick={() => {
                        setRange(value);
                        if (value !== "custom") setRangeOpen(false);
                      }}
                      className={cn(
                        "flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-left text-[14px] transition-colors hover:bg-ink-850 2xl:text-[15px]",
                        range === value ? "font-medium text-white" : "text-slate-700",
                      )}
                    >
                      {RANGE_LABEL[value]}
                      {range === value ? (
                        <span className="size-1.5 rounded-full bg-accent-500" aria-hidden />
                      ) : null}
                    </button>
                  ))}
                  {range === "custom" ? (
                    <div className="mt-1.5 grid gap-1.5 border-t border-ink-800 px-1 pt-2">
                      <label className="text-[13px] 2xl:text-[14px] text-slate-500">
                        From
                        <DateInput
                          id="enquiry-logged-from"
                          value={customFrom}
                          onChange={setCustomFrom}
                          className="mt-0.5 h-8 px-2 text-[14px] 2xl:text-[15px]"
                        />
                      </label>
                      <label className="text-[13px] 2xl:text-[14px] text-slate-500">
                        To
                        <DateInput
                          id="enquiry-logged-to"
                          value={customTo}
                          onChange={setCustomTo}
                          className="mt-0.5 h-8 px-2 text-[14px] 2xl:text-[15px]"
                        />
                      </label>
                    </div>
                  ) : null}
                </div>
              ) : null}

              {/* The dates themselves: click to pick a custom range, starting from what is shown. */}
              <button
                type="button"
                onClick={() => {
                  setCustomFrom(logged.from);
                  setCustomTo(logged.to);
                  setRange("custom");
                  setRangeOpen(true);
                  setFilterOpen(false);
                }}
                aria-live="polite"
                className={cn(TOOL_BUTTON, "text-slate-600")}
                title="Pick the logged dates"
              >
                <CalendarDays className="size-3.5 text-slate-500" aria-hidden />
                {rangeButtonLabel(logged.from, logged.to)}
              </button>
            </div>

            {/* status switch */}
            <div
              role="tablist"
              aria-label="Status"
              className="flex items-center gap-0.5 overflow-x-auto rounded-lg bg-ink-950 p-0.5"
            >
              {(["all", ...STATUS_ORDER] as Tab[]).map((value) => {
                const active = tab === value;
                return (
                  <button
                    key={value}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    title={TAB_HELP[value]}
                    onClick={() => setTab(value)}
                    className={cn(
                      "inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-[14px] whitespace-nowrap transition-colors 2xl:h-8 2xl:text-[15px]",
                      active
                        ? "bg-ink-900 font-medium text-white shadow-[0_1px_2px_rgba(16,24,40,0.08)] ring-1 ring-ink-800"
                        : "text-slate-600 hover:text-white",
                    )}
                  >
                    {TAB_LABEL[value]}
                    <span className="text-slate-500 tabular-nums">
                      {listLoading ? "–" : tabCounts[value]}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="ml-auto flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search
                  className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-slate-500"
                  aria-hidden
                />
                <input
                  ref={searchRef}
                  type="search"
                  aria-label="Search enquiries"
                  value={searchInput}
                  onChange={(event) => setSearchInput(event.target.value)}
                  placeholder="Search…  /"
                  className="field-input h-8 w-52 py-0 pr-7 pl-8 text-[14px] 2xl:h-9 2xl:w-64 2xl:text-[15px]"
                />
                {searchInput ? (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchInput("");
                      setSearch("");
                    }}
                    aria-label="Clear search"
                    title="Clear search"
                    className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded p-0.5 text-slate-500 hover:text-white"
                  >
                    <X className="size-3.5" aria-hidden />
                  </button>
                ) : null}
              </div>

              <button
                type="button"
                onClick={() => exportCsv(rows)}
                disabled={rows.length === 0}
                className={cn(TOOL_BUTTON, "disabled:opacity-50")}
                title="Download the rows in view as CSV"
              >
                <Download className="size-3.5" aria-hidden />
                Export
              </button>

              <div ref={filterRef} className="relative">
                <button
                  type="button"
                  onClick={() => {
                    setFilterOpen(!filterOpen);
                    setRangeOpen(false);
                  }}
                  title="Filter by site state, crane type or start date"
                  aria-expanded={filterOpen}
                  aria-haspopup="dialog"
                  className={cn(TOOL_BUTTON, extraFilters > 0 && "border-accent-500/50 text-white")}
                >
                  <ListFilter className="size-3.5" aria-hidden />
                  Filter
                  {extraFilters > 0 ? (
                    <span className="grid size-4 place-items-center rounded-full bg-accent-500 text-[11px] 2xl:text-[12px] font-semibold text-white">
                      {extraFilters}
                    </span>
                  ) : null}
                </button>
                {filterOpen ? (
                  <div
                    role="dialog"
                    aria-label="Filters"
                    className="absolute top-full right-0 z-30 mt-2 w-80 rounded-xl border border-ink-800 bg-ink-900 shadow-lg"
                  >
                    <div className="flex items-center justify-between border-b border-ink-800 px-4 py-3">
                      <p className="text-[15px] 2xl:text-[16px] font-semibold text-white">Filters</p>
                      {extraFilters > 0 ? (
                        <span className="text-[13px] 2xl:text-[14px] text-slate-500 tabular-nums">
                          {extraFilters} active
                        </span>
                      ) : null}
                    </div>

                    <div className="space-y-4 px-4 py-4">
                      <div className="space-y-1.5">
                        <label htmlFor="filter-state" className={FILTER_LABEL}>
                          Site state
                        </label>
                        <select
                          id="filter-state"
                          value={stateFilter}
                          onChange={(event) => setStateFilter(event.target.value)}
                          className={FILTER_FIELD}
                        >
                          <option value="">Any state</option>
                          {stateOptions.map((name) => (
                            <option key={name} value={name}>
                              {name}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="space-y-1.5">
                        <label htmlFor="filter-crane" className={FILTER_LABEL}>
                          Crane type
                        </label>
                        <select
                          id="filter-crane"
                          value={craneFilter}
                          onChange={(event) => setCraneFilter(event.target.value)}
                          className={FILTER_FIELD}
                        >
                          <option value="">Any crane</option>
                          {craneOptions.map((name) => (
                            <option key={name} value={name}>
                              {name}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="space-y-1.5">
                        <label htmlFor="filter-start" className={FILTER_LABEL}>
                          Starts by
                        </label>
                        <DateInput
                          id="filter-start"
                          value={startBy}
                          onChange={setStartBy}
                          className={FILTER_FIELD}
                        />
                      </div>
                    </div>

                    <div className="flex items-center justify-end gap-2 border-t border-ink-800 px-4 py-3">
                      <button
                        type="button"
                        onClick={() => {
                          setStateFilter("");
                          setCraneFilter("");
                          setStartBy("");
                        }}
                        disabled={extraFilters === 0}
                        className="btn-secondary h-9 !px-3.5 !py-0 !text-[14px] 2xl:!text-[15px] disabled:opacity-50"
                      >
                        Clear all
                      </button>
                      <button
                        type="button"
                        onClick={() => setFilterOpen(false)}
                        className="btn-primary h-9 !px-4 !py-0 !text-[14px] 2xl:!text-[15px]"
                      >
                        Done
                      </button>
                    </div>
                  </div>
                ) : null}
              </div>
            </div>
          </div>

          {/* ---- table */}
          <div className="mt-4 min-h-0 flex-1 overflow-auto">
            {list.isError ? (
              <div className="mx-auto max-w-xl p-6">
                <Alert tone="error">
                  {list.error instanceof Error ? list.error.message : "Could not load enquiries."}
                </Alert>
                <button
                  type="button"
                  onClick={() => void list.refetch()}
                  className="btn-secondary mt-3 !py-1.5 !text-[15px] 2xl:!text-[16px]"
                >
                  <RotateCcw className="size-4" aria-hidden />
                  Retry
                </button>
              </div>
            ) : listLoading ? (
              <div className="divide-y divide-ink-800" aria-busy="true" aria-label="Loading enquiries">
                <div className="h-10 rounded-lg bg-ink-950" />
                {[0, 1, 2, 3, 4, 5, 6, 7].map((row) => (
                  <div
                    key={row}
                    className="flex animate-pulse items-center gap-8 px-3 py-4 motion-reduce:animate-none"
                  >
                    <div className="h-3 w-24 rounded bg-ink-800" />
                    <div className="h-3 w-40 rounded bg-ink-800" />
                    <div className="h-3 w-32 rounded bg-ink-800" />
                    <div className="h-4 w-24 rounded-md bg-ink-800" />
                    <div className="ml-auto h-3 w-20 rounded bg-ink-800" />
                  </div>
                ))}
              </div>
            ) : rows.length === 0 ? (
              <div className="mx-auto flex max-w-sm flex-col items-center px-6 py-20 text-center">
                <span className="grid size-11 place-items-center rounded-full bg-ink-950 text-slate-500">
                  <Inbox className="size-5" strokeWidth={1.5} aria-hidden />
                </span>
                <p className="mt-4 text-[16px] 2xl:text-[17px] font-semibold text-white">
                  {nothingAtAll ? "No enquiries yet" : "No matching enquiries"}
                </p>
                <p className="mt-1 text-[15px] 2xl:text-[16px] leading-relaxed text-slate-600">
                  {nothingAtAll
                    ? "Raise the first requirement and it will appear here, ready to source."
                    : activeFilters
                      ? "Try a different search, date or filter."
                      : EMPTY_HINT[tab]}
                </p>
                {nothingAtAll && canCreate ? (
                  <Link to="/app/enquiries/new"
                title="Log a new crane enquiry" className="btn-primary mt-5 !py-1.5 !text-[15px] 2xl:!text-[16px]">
                    <Plus className="size-4" aria-hidden />
                    New enquiry
                  </Link>
                ) : activeFilters ? (
                  <button
                    type="button"
                    onClick={clearFilters}
                    className="btn-secondary mt-5 !py-1.5 !text-[15px] 2xl:!text-[16px]"
                  >
                    Reset view
                  </button>
                ) : null}
              </div>
            ) : (
              <>
                {/* phone and small laptop: one compact card per enquiry */}
                <ul className="divide-y divide-ink-800 lg:hidden">
                  {visibleRows.map((row) => {
                    const urgency = urgencyOf(row);
                    return (
                      <li key={row.id}>
                        <button
                          type="button"
                          onClick={() => setSelectedId(row.id)}
                          data-selected={row.id === selectedId}
                          title={`Preview ${row.enquiryNo}`}
                          className="fiori-row block w-full px-1 py-4 text-left leading-6"
                        >
                          <span className="flex items-center justify-between gap-3">
                            <span className="font-semibold text-white tabular-nums">{row.enquiryNo}</span>
                            <StatusBadge status={row.overallStatus} />
                          </span>
                          <span className="mt-1 block truncate text-[15px] 2xl:text-[16px] text-slate-700">
                            {siteOf(row)}
                          </span>
                          <span className="mt-0.5 block text-[14px] 2xl:text-[15px] text-slate-500 tabular-nums">
                            Start date {shortDate(row.startDate)}
                            {urgency ? (
                              <span
                                className={cn(
                                  "font-medium",
                                  urgency.tone === "late" ? "text-red-700" : "text-amber-700",
                                )}
                              >
                                {" "}
                                · {urgency.short}
                              </span>
                            ) : null}
                            {" · "}
                            {activityOf(row).label}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>

                {/* laptop and up */}
                <table className="hidden w-full table-fixed border-separate border-spacing-0 text-[15px] lg:table 2xl:text-[16px]">
                  <caption className="sr-only">
                    Enquiries. Use the arrow keys to move between rows and Enter to preview one.
                  </caption>
                  {compact ? (
                    <colgroup>
                      <col className="w-[17%]" />
                      <col className="w-[25%]" />
                      <col className="w-[22%]" />
                      <col className="w-[18%]" />
                      <col className="w-[18%]" />
                    </colgroup>
                  ) : (
                    <colgroup>
                      <col className="w-[12%]" />
                      <col className="w-[17%]" />
                      <col className="w-[15%]" />
                      <col className="w-[13%]" />
                      <col className="w-[12%]" />
                      <col className="w-[8%]" />
                      <col className="w-[13%]" />
                      <col className="w-[10%]" />
                    </colgroup>
                  )}
                  <thead className="sticky top-0 z-10">
                    <tr className="bg-ink-950 [&>th:first-child]:rounded-l-lg [&>th:last-child]:rounded-r-lg">
                      <SortHead label="Enquiry no" sortKey="enquiry" sort={sort} dir={dir} onSort={onSort} className="w-40" />
                      <SortHead label="Site" sortKey="site" sort={sort} dir={dir} onSort={onSort} />
                      <th
                        scope="col"
                        className="px-3 py-2.5 text-left text-[13px] font-medium tracking-[0.06em] whitespace-nowrap text-slate-500 uppercase 2xl:text-[14px]"
                      >
                        Requirement
                      </th>
                      <SortHead label="Status" sortKey="status" sort={sort} dir={dir} onSort={onSort} />
                      <SortHead label="Start date" sortKey="start" sort={sort} dir={dir} onSort={onSort} />
                      {compact ? null : (
                        <>
                          <SortHead label="Days open" sortKey="age" sort={sort} dir={dir} onSort={onSort} />
                          <SortHead
                            label="Last activity"
                            sortKey="activity"
                            sort={sort}
                            dir={dir}
                            onSort={onSort}
                            className="hidden xl:table-cell"
                          />
                          <SortHead label="Logged" sortKey="logged" sort={sort} dir={dir} onSort={onSort} className="hidden xl:table-cell" />
                        </>
                      )}
                    </tr>
                  </thead>
                  <tbody ref={tbodyRef} className="[&>tr>td]:border-b [&>tr>td]:border-ink-800">
                    {visibleRows.map((row, index) => {
                      const urgency = urgencyOf(row);
                      const groups = requirementGroups(row);
                      const age = ageOf(row);
                      const activity = activityOf(row);
                      const selected = row.id === selectedId;
                      const stateName = row.siteStateName ? titleCase(row.siteStateName) : "";
                      const cityName = titleCase(row.shipToCity);
                      const showState =
                        Boolean(stateName) && !cityName.toLowerCase().includes(stateName.toLowerCase());

                      return (
                        <tr
                          key={row.id}
                          data-row-id={row.id}
                          data-selected={selected}
                          tabIndex={0}
                          aria-current={selected ? "true" : undefined}
                          onClick={() => setSelectedId(row.id)}
                          onKeyDown={(event) => onRowKeyDown(event, index)}
                          title={`Click to preview ${row.enquiryNo}`}
                          className="fiori-row cursor-pointer"
                        >
                          <td className="px-3 py-4 align-middle whitespace-nowrap">
                            <Link
                              to="/app/enquiries/$enquiryId"
                              params={{ enquiryId: row.id }}
                              onClick={stopRowClick}
                              onKeyDown={stopRowKey}
                              className="font-semibold text-white tabular-nums hover:underline"
                              title={`Open enquiry ${row.enquiryNo}`}
                            >
                              {row.enquiryNo}
                            </Link>
                          </td>
                          <td className={cn(TD, "truncate text-slate-700")} title={siteOf(row)}>
                            {cityName}
                            {showState ? <span className="text-slate-500">, {stateName}</span> : null}
                          </td>
                          <td className={cn(TD, "truncate text-slate-700")} title={groups.join(" · ")}>
                            {groups.length > 0 ? (
                              groups.join(" · ")
                            ) : (
                              <span className="text-slate-500">—</span>
                            )}
                          </td>
                          <td className={TD}>
                            <StatusBadge status={row.overallStatus} />
                          </td>
                          <td className={cn(TD, "text-slate-700 tabular-nums")}>
                            {urgency ? (
                              // Active, cranes still unsourced, and the start is overdue or
                              // within 7 days: a glowing red dot.
                              <span
                                title={`${urgency.long}, cranes still unsourced`}
                                className="inline-flex items-center gap-2"
                              >
                                <span className="glow-dot size-2 shrink-0 rounded-full bg-red-500" aria-hidden />
                                {row.startDate ? shortDate(row.startDate) : "TBC"}
                                <span className="text-[13px] font-medium text-red-700 2xl:text-[14px]">
                                  {urgency.short}
                                </span>
                              </span>
                            ) : (
                              <>
                                {row.startDate ? (
                                  shortDate(row.startDate)
                                ) : (
                                  <span className="text-slate-500">TBC</span>
                                )}
                              </>
                            )}
                          </td>
                          {compact ? null : (
                            <>
                          <td
                            className={cn(
                              TD,
                              "tabular-nums",
                              age?.tone === "fresh" && "text-slate-700",
                              age?.tone === "closed" && "text-slate-500",
                            )}
                            title={age ? `Logged ${age.days} ${age.days === 1 ? "day" : "days"} ago` : undefined}
                          >
                            {age ? (age.days === 0 ? "Today" : `${age.days}d`) : "—"}
                          </td>
                          <td
                            className={cn(TD, "truncate hidden xl:table-cell")}
                            title={`${activity.label}${activity.by ? ` by ${activity.by}` : ""} · ${formatDateTime(activity.at)}`}
                          >
                            <span className="text-slate-700">{activity.label}</span>
                            <span className="text-slate-500"> · {relativeTime(activity.at)}</span>
                          </td>
                          <td className={cn(TD, "text-slate-600 tabular-nums hidden xl:table-cell")}>
                            {shortDate(row.enquiryDate)}
                          </td>
                            </>
                          )}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>

                {/* ---- load more */}
                <div className="flex flex-col items-center gap-1 py-4">
                  {rows.length > shown ? (
                    <button
                      type="button"
                      onClick={() => setShown(shown + PAGE_SIZE)}
                      title={`Show ${Math.min(PAGE_SIZE, rows.length - shown)} more`}
                      className="inline-flex items-center gap-1 rounded-md px-3 py-1.5 text-[14px] font-medium text-accent-400 transition-colors hover:bg-accent-500/10 2xl:text-[15px]"
                    >
                      Load more
                      <ChevronDown className="size-3.5" aria-hidden />
                    </button>
                  ) : null}
                  <p className="text-[13px] text-slate-500 tabular-nums 2xl:text-[14px]">
                    Showing {Math.min(shown, rows.length)} of {rows.length}
                    {activeFilters ? (
                      <>
                        {" · "}
                        <button
                          type="button"
                          onClick={clearFilters}
                          className="font-medium text-slate-600 hover:text-white hover:underline"
                        >
                          Reset view
                        </button>
                      </>
                    ) : null}
                  </p>
                </div>
              </>
            )}
          </div>
        </section>
      </div>

      {/* ========================================== docked object preview pane */}
      {previewOpen ? (
        <aside
          role="complementary"
          aria-label="Enquiry preview"
          className="enq-slide fixed inset-0 z-40 flex flex-col overflow-hidden bg-ink-900 text-neutral-200 lg:static lg:inset-auto lg:z-auto lg:w-[420px] 2xl:w-[500px] lg:shrink-0 lg:rounded-2xl lg:border lg:border-ink-800"
        >
          <div className="flex shrink-0 items-center justify-between gap-3 border-b border-ink-800 px-5 py-3">
            <div className="flex min-w-0 items-center gap-3">
              <p className="font-mono text-[15px] 2xl:text-[17px] font-semibold text-white tabular-nums">
                {selectedRow?.enquiryNo ?? enquiry?.enquiryNo ?? ""}
              </p>
              {selectedRow ? (
                <span className="text-[14px] 2xl:text-[16px]">
                  <ObjectStatus status={selectedRow.overallStatus} />
                </span>
              ) : null}
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {canCreate && selectedId ? (
                <Link
                  to="/app/enquiries/$enquiryId/edit"
                  params={{ enquiryId: selectedId }}
                  title="Edit enquiry"
                  aria-label="Edit enquiry"
                  className="grid size-8 place-items-center rounded-md text-slate-600 transition-colors hover:bg-ink-800 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-500"
                >
                  <Pencil className="size-[18px]" aria-hidden />
                </Link>
              ) : null}
            <button
              type="button"
              onClick={() => setSelectedId(null)}
              aria-label="Close preview"
              title="Close (Esc)"
              className="grid size-8 place-items-center rounded-md text-slate-600 transition-colors hover:bg-ink-800 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-500"
            >
              <X className="size-5" aria-hidden />
            </button>
            </div>
          </div>

          {detail.isPending ? (
            <div className="flex flex-1 items-center justify-center">
              <Spinner />
            </div>
          ) : detail.isError || !enquiry ? (
            <div className="p-5">
              <Alert tone="error">
                {detail.error instanceof Error ? detail.error.message : "Could not load this enquiry."}
              </Alert>
            </div>
          ) : (
            <>
              <div className="min-h-0 flex-1 overflow-y-auto">
                {/* ---- object header */}
                <div className="px-5 pt-4 pb-5">
                  <h2 className="text-[20px] 2xl:text-[24px] leading-tight font-semibold text-white">
                    {siteOf(enquiry)}
                  </h2>
                  <p className="mt-1 text-[15px] 2xl:text-[17px] text-slate-600">
                    {selectedRow?.project ?? siteLine(enquiry)}
                  </p>

                  {selectedUrgency ? (
                    <div
                      className={cn(
                        "mt-4 flex items-start gap-2 rounded-lg px-3 py-2 text-[14px] 2xl:text-[16px]",
                        selectedUrgency.tone === "late"
                          ? "bg-red-500/10 text-red-700"
                          : "bg-amber-500/10 text-amber-700",
                      )}
                    >
                      <CircleAlert className="mt-px size-4 shrink-0" aria-hidden />
                      <span>
                        <span className="font-semibold">{selectedUrgency.long}.</span>{" "}
                        {selectedRow
                          ? `${selectedRow.craneCount - selectedRow.sourcedCranes} of ${selectedRow.craneCount} cranes still need a vendor.`
                          : ""}
                      </span>
                    </div>
                  ) : null}

                  <dl className="mt-4 grid grid-cols-2 gap-x-5 gap-y-3">
                    <div>
                      <dt className="enq-label !text-[13px] 2xl:!text-[14px]">Logged</dt>
                      <dd className="enq-value !text-[15px] 2xl:!text-[17px]">{fullDate(enquiry.enquiryDate)}</dd>
                    </div>
                    <div>
                      <dt className="enq-label !text-[13px] 2xl:!text-[14px]">First start</dt>
                      <dd className="enq-value !text-[15px] 2xl:!text-[17px]">
                        {selectedRow ? fullDate(selectedRow.startDate) : "—"}
                      </dd>
                    </div>
                    <div>
                      <dt className="enq-label !text-[13px] 2xl:!text-[14px]">Last updated</dt>
                      <dd
                        className="enq-value !text-[15px] 2xl:!text-[17px]"
                        title={formatDateTime(enquiry.updatedAt)}
                      >
                        {relativeTime(enquiry.updatedAt)}
                      </dd>
                    </div>
                  </dl>
                </div>

                {/* ---- section: crane requirements */}
                <div className="border-t border-ink-800">
                  <h3 className="flex items-baseline gap-2 bg-ink-950 px-5 py-2.5 text-[14px] 2xl:text-[16px] font-semibold text-slate-700">
                    Crane requirements
                    <span className="font-normal text-slate-500 tabular-nums">
                      {enquiry.lines.length}
                    </span>
                  </h3>
                  {enquiry.lines.length === 0 ? (
                    <p className="px-5 py-8 text-center text-[15px] 2xl:text-[17px] text-slate-500">
                      This enquiry has no lines yet.
                    </p>
                  ) : (
                    <ul>{enquiry.lines.map((line) => renderLine(line))}</ul>
                  )}
                </div>
              </div>

              {/* ---- footer toolbar */}
              <div className="flex shrink-0 gap-2 border-t border-ink-800 bg-ink-900 p-3">
                <Link
                  to="/app/enquiries/$enquiryId"
                  params={{ enquiryId: enquiry.id }}
                  title="Open the full enquiry page"
                  className="btn-primary flex flex-1 !py-2 !text-[15px] 2xl:!text-[17px]"
                >
                  Open full enquiry
                  <ArrowRight className="size-4" aria-hidden />
                </Link>
              </div>
            </>
          )}
        </aside>
      ) : null}

      {/* ------------------------------------------------------- RFQ dialog */}
      <CreateRfqWizard line={rfqLine} onClose={() => setRfqLine(null)} />
    </div>
  );
}
