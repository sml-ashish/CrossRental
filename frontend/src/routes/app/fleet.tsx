import { useEffect, useState, type MouseEvent, type ReactNode } from "react";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Check,
  ChevronDown,
  Copy,
  MapPin,
  Pencil,
  Plus,
  Search,
  Upload,
  X,
} from "lucide-react";
import {
  confirmCraneAccurate,
  deactivateCrane,
  downloadLoadChart,
  fetchReferenceData,
  isSystemLocked,
  listCranes,
  previewLocationFromLink,
  quickUpdateCrane,
  reactivateCrane,
  uploadLoadChart,
  type Crane,
  type QuickUpdate,
  getUpcomingReservations,
} from "@/lib/fleet";
import {
  CRANE_STATUS_PILL_TONES,
  CRANE_STATUS_VALUES,
  craneStatusCompactLabel,
  craneStatusDot,
  craneStatusLabel,
  isReservedStatus,
  keepsAvailableFrom,
  needsAvailableFrom,
  statusReminder,
  type CraneStatus,
} from "@/lib/craneStatus";
import { toast } from "sonner";
import { Alert } from "@/components/ui/alert";
import { BulkCraneUpload } from "@/components/crane-bulk-upload";
import { BulkLoadCharts } from "@/components/bulk-load-charts";
import { Dialog } from "@/components/ui/dialog";
import { DateInput, Field, Select, TextInput } from "@/components/ui/form";
import { CitySelect } from "@/components/city-select";
import { Menu, type MenuItem as MenuItemSpec } from "@/components/ui/menu";
import { PageBackButton } from "@/components/ui/page-back-button";
import { Spinner } from "@/components/ui/spinner";
import { StatusPill, type StatusPillTone } from "@/components/ui/status-pill";
import { cn } from "@/lib/cn";
import { craneMakeModel, craneTypeLabel, formatCapacityT, formatDate as sharedFormatDate, lastConfirmedDateAge } from "@/lib/format";
import { enquiryPageClass } from "@/lib/enquiryLayout";
import { formatInr } from "@/lib/quotations";
import {
  counterAwaitingVendor,
  getVendorCraneQuotes,
  VENDOR_CRANE_QUOTES_KEY,
  type VendorCraneQuotes,
} from "@/lib/vendorCraneQuotes";
import { useTheme } from "@/lib/theme";
import { CraneCode, craneCodeText } from "@/components/ui/crane-code";

/**
 * The vendor's fleet workspace.
 *
 * One ruled report surface: what each crane is, what it is doing, where it is,
 * and how recently that was checked. The vendor's five statuses are changed in
 * place; Deployed is a flag on a reserved crane and moves it to the booked
 * enquiry's site. Anything that needs a full form goes to the crane form.
 *
 * Deactivated cranes are fetched with the list so the toggle can say how many
 * there are; the toggle itself only filters the view.
 */

type StatusChip = "all" | CraneStatus;
type SortKey = "check" | "name" | "capacity" | "status" | "location" | "confirmed" | "quotes";
type SortDir = "asc" | "desc";
type TodoFilter = "missing-chart" | "needs-check" | "no-pin" | null;
/** Filters from the vendor's live quotes: quoted at all, a counter to answer, a date clash. */
type QuoteFilter = "quoted" | "countered" | "clash" | null;

function matchesQuoteFilter(entry: VendorCraneQuotes | undefined, filter: QuoteFilter): boolean {
  if (filter === null) return true;
  if (!entry) return false;
  if (filter === "countered") return entry.quotes.some(counterAwaitingVendor);
  if (filter === "clash") {
    return entry.quotes.some((quote) => quote.clashes.booked || quote.clashes.overlapsWith.length > 0);
  }
  return true;
}

const STATUS_CHIPS: ReadonlyArray<{ value: StatusChip; label: string }> = [
  { value: "all", label: "All" },
  ...CRANE_STATUS_VALUES.map((status) => ({
    value: status,
    label: craneStatusCompactLabel(status),
  })),
];

const SORT_OPTIONS: ReadonlyArray<{ value: SortKey; label: string }> = [
  { value: "check", label: "Check first" },
  { value: "name", label: "Name" },
  { value: "capacity", label: "Capacity" },
  { value: "status", label: "Status" },
  { value: "location", label: "Location" },
  { value: "confirmed", label: "Longest unconfirmed" },
  { value: "quotes", label: "Most live quotes" },
];

/** The direction a sort starts in: A–Z for text, biggest / most urgent first for numbers. */
const DEFAULT_SORT_DIR: Record<SortKey, SortDir> = {
  check: "desc",
  name: "asc",
  capacity: "desc",
  status: "asc",
  location: "asc",
  confirmed: "desc",
  quotes: "desc",
};

const STATUS_TONES: Record<CraneStatus, StatusPillTone> = CRANE_STATUS_PILL_TONES;

/**
 * The fleet view lives in the URL so a filtered list survives a refresh and can
 * be shared. Every value is validated on read: a hand-typed or stale parameter
 * is dropped rather than left in the URL or applied.
 */
interface FleetSearch {
  status?: string;
  type?: string;
  state?: string;
  q?: string;
  todo?: "missing-chart" | "needs-check" | "no-pin";
  quotes?: "quoted" | "countered" | "clash";
  sort?: string;
  dir?: "asc" | "desc";
  deactivated?: "1";
}

function parseStatusChip(value: unknown): StatusChip {
  if (value === "all") return "all";
  return (CRANE_STATUS_VALUES as readonly string[]).includes(value as string)
    ? (value as CraneStatus)
    : "all";
}

function parseTodo(value: unknown): TodoFilter {
  return value === "missing-chart" || value === "needs-check" || value === "no-pin" ? value : null;
}

function parseQuoteFilter(value: unknown): QuoteFilter {
  return value === "quoted" || value === "countered" || value === "clash" ? value : null;
}

function parseSortKey(value: unknown): SortKey {
  return SORT_OPTIONS.some((option) => option.value === value) ? (value as SortKey) : "check";
}

function parseSortDir(value: unknown, sort: SortKey): SortDir {
  return value === "asc" || value === "desc" ? value : DEFAULT_SORT_DIR[sort];
}

// The same header and cell rhythm as SML's Fleet list.
const TH =
  "px-3 py-2.5 text-left text-[13px] font-medium tracking-[0.06em] whitespace-nowrap text-slate-500 uppercase 2xl:text-[14px]";
const ROW_TD = "px-3 py-4 align-top leading-6 2xl:py-[18px]";

const ROW_LINK =
  "rounded-sm text-[13px] font-medium text-accent-400 2xl:text-[14px] transition-colors hover:text-accent-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-500";

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function todayKey(): string {
  const now = new Date();
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function formatDate(iso: string): string {
  return sharedFormatDate(iso);
}

function titleCase(value: string): string {
  return value
    .split(" ")
    .map((word) =>
      word.length === 0 ? word : word.charAt(0).toUpperCase() + word.slice(1).toLowerCase(),
    )
    .join(" ");
}

function craneName(crane: Crane): string {
  const name = craneMakeModel(crane.make, crane.model);
  return name.length > 0 ? name : crane.serialRegistrationNo;
}

/** A dated status past its date, or moving for 30+ days (same rule as the server). */
function availabilityPassed(crane: Crane): boolean {
  return statusReminder(crane, todayKey()) !== null;
}

/** Stale, due, a status date that has gone by, or a crane moving too long. */
function needsStatusCheck(crane: Crane): boolean {
  return (
    crane.isActive &&
    (crane.freshness.stale || crane.freshness.dueForUpdate || availabilityPassed(crane))
  );
}

function attentionScore(crane: Crane): number {
  let score = 0;
  if (needsStatusCheck(crane)) score += 4;
  if (!crane.loadChart) score += 2;
  if (crane.locationUnverified) score += 1;
  if (!crane.isActive) score += 1;
  return score;
}

function matchesTodo(crane: Crane, todo: TodoFilter): boolean {
  if (todo === null) return true;
  if (todo === "missing-chart") return crane.loadChart === null;
  if (todo === "needs-check") return needsStatusCheck(crane);
  return crane.locationUnverified;
}

function matchesStatusChip(crane: Crane, chip: StatusChip): boolean {
  if (chip === "all") return true;
  return crane.currentStatus === chip;
}

function locationText(crane: Crane): string {
  return `${crane.currentLocation ?? ""} ${crane.state?.name ?? ""}`.trim();
}

/** Ascending comparison for a key; the name breaks ties, always A–Z. */
/** Live RFQs the crane is quoted on, then its top daily rate: [count, rate]. */
function quoteRank(entry: VendorCraneQuotes | undefined): [number, number] {
  if (!entry || entry.quotes.length === 0) return [0, 0];
  return [entry.quotes.length, Math.max(...entry.quotes.map((quote) => quote.latest.dailyRate))];
}

function compareBy(
  sort: SortKey,
  left: Crane,
  right: Crane,
  quotesByCrane: ReadonlyMap<string, VendorCraneQuotes>,
): number {
  if (sort === "quotes") {
    const [leftCount, leftRate] = quoteRank(quotesByCrane.get(left.id));
    const [rightCount, rightRate] = quoteRank(quotesByCrane.get(right.id));
    return leftCount - rightCount || leftRate - rightRate;
  }
  if (sort === "capacity") return left.capacityT - right.capacityT;
  if (sort === "status") {
    return craneStatusLabel(left.currentStatus).localeCompare(craneStatusLabel(right.currentStatus));
  }
  if (sort === "location") return locationText(left).localeCompare(locationText(right));
  if (sort === "confirmed") {
    return left.freshness.daysSinceUpdate - right.freshness.daysSinceUpdate;
  }
  if (sort === "check") return attentionScore(left) - attentionScore(right);
  return craneName(left).localeCompare(craneName(right));
}

function sortCranes(
  cranes: Crane[],
  sort: SortKey,
  dir: SortDir,
  quotesByCrane: ReadonlyMap<string, VendorCraneQuotes>,
): Crane[] {
  const sign = dir === "asc" ? 1 : -1;
  const sorted = [...cranes];
  sorted.sort(
    (left, right) =>
      sign * compareBy(sort, left, right, quotesByCrane) || craneName(left).localeCompare(craneName(right)),
  );
  return sorted;
}

interface CraneActions {
  busy: boolean;
  onQuickUpdate: (crane: Crane, input: QuickUpdate) => Promise<void>;
  onConfirm: (crane: Crane) => void;
  onConfirmLocation: (crane: Crane) => void;
  onDuplicate: (crane: Crane) => void;
  onDeactivate: (crane: Crane) => void;
  onReactivate: (crane: Crane) => void;
  onUploadChart: (crane: Crane, file: File) => void;
  onDownloadChart: (crane: Crane) => void;
}

export function FleetPage() {
  const { theme } = useTheme();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const routeSearch = useSearch({ strict: false }) as FleetSearch;
  const initialSort = parseSortKey(routeSearch.sort);

  const [statusChip, setStatusChip] = useState<StatusChip>(() => parseStatusChip(routeSearch.status));
  const [typeOfCraneCode, setTypeOfCraneCode] = useState(() =>
    typeof routeSearch.type === "string" ? routeSearch.type : "",
  );
  const [stateCode, setStateCode] = useState(() =>
    typeof routeSearch.state === "string" ? routeSearch.state : "",
  );
  const [showDeactivated, setShowDeactivated] = useState(() => routeSearch.deactivated === "1");
  const [searchText, setSearchText] = useState(() =>
    typeof routeSearch.q === "string" ? routeSearch.q : "",
  );
  const [query, setQuery] = useState(() =>
    typeof routeSearch.q === "string" ? routeSearch.q : "",
  );
  const [todo, setTodo] = useState<TodoFilter>(() => parseTodo(routeSearch.todo));
  const [sort, setSort] = useState<SortKey>(initialSort);
  const [sortDir, setSortDir] = useState<SortDir>(() => parseSortDir(routeSearch.dir, initialSort));
  const chooseSort = (key: SortKey) => {
    setSort(key);
    setSortDir(DEFAULT_SORT_DIR[key]);
  };
  // A header click sorts by that column; a second click on it flips the direction.
  const toggleSort = (key: SortKey) => {
    if (key === sort) setSortDir((dir) => (dir === "asc" ? "desc" : "asc"));
    else chooseSort(key);
  };
  const [actionError, setActionError] = useState<string | null>(null);
  const [confirmingAll, setConfirmingAll] = useState(false);
  const [confirmAllOpen, setConfirmAllOpen] = useState(false);
  const [deactivating, setDeactivating] = useState<Crane | null>(null);
  // Which cranes are quoted on live RFQs: the Quotes column and its filters.
  // The comparison itself is on each crane's page.
  const craneQuotes = useQuery({ queryKey: VENDOR_CRANE_QUOTES_KEY, queryFn: getVendorCraneQuotes });
  const quotesByCrane = new Map(
    (craneQuotes.data?.cranes ?? []).map((entry) => [entry.crane.id, entry]),
  );
  const [quoteFilter, setQuoteFilter] = useState<QuoteFilter>(() => parseQuoteFilter(routeSearch.quotes));
  const quoteCounts = {
    quoted: quotesByCrane.size,
    countered: [...quotesByCrane.values()].filter((entry) => matchesQuoteFilter(entry, "countered")).length,
    clash: [...quotesByCrane.values()].filter((entry) => matchesQuoteFilter(entry, "clash")).length,
  };

  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(searchText.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [searchText]);

  // Shareable view: every filter and the sort live in the URL (replace, so
  // filtering does not fill the back stack). Invalid or stale parameters are
  // dropped here on the first render after they are read.
  useEffect(() => {
    void navigate({
      to: "/app/fleet",
      replace: true,
      search: {
        ...(statusChip !== "all" ? { status: statusChip } : {}),
        ...(typeOfCraneCode ? { type: typeOfCraneCode } : {}),
        ...(stateCode ? { state: stateCode } : {}),
        ...(query ? { q: query } : {}),
        ...(todo ? { todo } : {}),
        ...(quoteFilter ? { quotes: quoteFilter } : {}),
        ...(sort !== "check" ? { sort } : {}),
        ...(sortDir !== DEFAULT_SORT_DIR[sort] ? { dir: sortDir } : {}),
        ...(showDeactivated ? { deactivated: "1" as const } : {}),
      },
    });
  }, [
    statusChip,
    typeOfCraneCode,
    stateCode,
    query,
    todo,
    quoteFilter,
    sort,
    sortDir,
    showDeactivated,
    navigate,
  ]);

  const reference = useQuery({
    queryKey: ["fleet", "reference-data"],
    queryFn: fetchReferenceData,
    staleTime: 5 * 60_000,
  });

  const serverStatus =
    statusChip === "all" ? "" : statusChip;

  const fleet = useQuery({
    queryKey: ["fleet", "list", serverStatus, typeOfCraneCode, stateCode, query, true],
    queryFn: () =>
      listCranes({
        status: serverStatus,
        typeOfCraneCode,
        stateCode,
        search: query,
        includeInactive: true,
      }),
  });

  // The whole fleet, ignoring the filters, for matching bulk load-chart files.
  const wholeFleet = useQuery({
    queryKey: ["fleet", "list", "own-all"],
    queryFn: () => listCranes({ includeInactive: true }),
  });

  const refresh = () => queryClient.invalidateQueries({ queryKey: ["fleet"] });

  const confirmAccurate = useRowAction({ onDone: refresh, onError: setActionError });
  const deactivate = useRowAction({ onDone: refresh, onError: setActionError });
  const reactivate = useRowAction({ onDone: refresh, onError: setActionError });
  const quickUpdate = useMutation({
    mutationFn: ({ craneId, input }: { craneId: string; input: QuickUpdate }) =>
      quickUpdateCrane(craneId, input),
    onSuccess: () => {
      setActionError(null);
      void refresh();
    },
  });
  const uploadChart = useMutation({
    mutationFn: ({ craneId, file }: { craneId: string; file: File }) =>
      uploadLoadChart(craneId, file),
    onSuccess: () => {
      setActionError(null);
      toast.success("Load chart uploaded.");
      void refresh();
    },
    onError: (error: unknown) =>
      setActionError(error instanceof Error ? error.message : "The upload failed."),
  });

  const busy =
    confirmAccurate.isPending ||
    deactivate.isPending ||
    reactivate.isPending ||
    quickUpdate.isPending ||
    uploadChart.isPending ||
    confirmingAll;

  // The tiles, the caption's total and the attention counts read the whole
  // fleet, so filtering the list never shrinks them; the visible list below
  // stays on the server-filtered query.
  const allCranes = wholeFleet.data?.cranes ?? [];
  const filteredCranes = fleet.data?.cranes ?? [];
  const activeCranes = allCranes.filter((crane) => crane.isActive);
  const inactiveCount = allCranes.length - activeCranes.length;
  const shownCranes = showDeactivated ? allCranes : activeCranes;

  const needChartCount = activeCranes.filter((crane) => !crane.loadChart).length;
  const needCheckCranes = activeCranes.filter(needsStatusCheck);
  const noPinCount = activeCranes.filter((crane) => crane.locationUnverified).length;


  const chipCounts = Object.fromEntries([
    ["all", activeCranes.length],
    ...CRANE_STATUS_VALUES.map((status) => [status, 0]),
  ]) as Record<StatusChip, number>;
  for (const crane of activeCranes) {
    chipCounts[crane.currentStatus] += 1;
  }

  const hasFilters =
    searchText.trim() !== "" ||
    statusChip !== "all" ||
    typeOfCraneCode !== "" ||
    stateCode !== "" ||
    todo !== null ||
    quoteFilter !== null;

  const visibleCranes = sortCranes(
    filteredCranes.filter(
      (crane) =>
        (showDeactivated || crane.isActive) &&
        matchesStatusChip(crane, statusChip) &&
        matchesTodo(crane, todo) &&
        matchesQuoteFilter(quotesByCrane.get(crane.id), quoteFilter),
    ),
    sort,
    sortDir,
    quotesByCrane,
  );

  const clearFilters = () => {
    setSearchText("");
    setQuery("");
    setStatusChip("all");
    setTypeOfCraneCode("");
    setStateCode("");
    setTodo(null);
    setQuoteFilter(null);
  };

  const confirmAll = async () => {
    if (needCheckCranes.length === 0) return;
    const count = needCheckCranes.length;
    setConfirmingAll(true);
    setActionError(null);
    const results = await Promise.allSettled(
      needCheckCranes.map((crane) => confirmCraneAccurate(crane.id)),
    );
    const failed: Crane[] = [];
    results.forEach((result, index) => {
      const crane = needCheckCranes[index];
      if (result.status === "rejected" && crane) failed.push(crane);
    });
    await refresh();
    setConfirmAllOpen(false);
    if (failed.length === 0) toast.success(`${count} confirmed`);
    else setActionError(`Could not confirm ${failed.map((c) => c.serialRegistrationNo).join(", ")}.`);
    setConfirmingAll(false);
  };

  const actions: CraneActions = {
    busy,
    onQuickUpdate: (crane, input) =>
      quickUpdate.mutateAsync({ craneId: crane.id, input }).then(() => undefined),
    onConfirm: (crane) =>
      confirmAccurate.mutate({
        run: () => confirmCraneAccurate(crane.id),
        success: "Current status confirmed.",
      }),
    onConfirmLocation: (crane) =>
      confirmAccurate.mutate({
        run: () => confirmCraneAccurate(crane.id),
        success: "Current location confirmed.",
      }),
    onDuplicate: (crane) =>
      void navigate({
        to: "/app/fleet/new",
        search: { duplicate: crane.id, vendorId: undefined },
      }),
    onDeactivate: (crane) =>
      deactivate.mutate({
        run: () => deactivateCrane(crane.id),
        success: "Crane deactivated.",
      }),
    onReactivate: (crane) =>
      reactivate.mutate({
        run: () => reactivateCrane(crane.id),
        success: "Crane reactivated.",
      }),
    onUploadChart: (crane, file) => uploadChart.mutate({ craneId: crane.id, file }),
    onDownloadChart: (crane) => {
      void downloadLoadChart(crane).catch((error: unknown) =>
        setActionError(error instanceof Error ? error.message : "The download failed."),
      );
    },
  };

  // The count tiles: every crane, each status (the server filters by it), and
  // the two quote counts. A status tile and a quote tile do not combine.
  const tiles: Array<{
    key: string;
    label: string;
    count: number;
    dot?: string;
    active: boolean;
    onClick: () => void;
  }> = [
    ...STATUS_CHIPS.map((chip) => ({
      key: chip.value,
      label: chip.value === "all" ? "All cranes" : chip.label,
      count: chipCounts[chip.value],
      dot: chip.value === "all" ? undefined : craneStatusDot(chip.value),
      active: statusChip === chip.value && (quoteFilter === null || quoteFilter === "clash"),
      onClick: () => {
        setStatusChip(chip.value);
        setQuoteFilter(null);
      },
    })),
    {
      key: "quoted",
      label: "On live RFQs",
      count: quoteCounts.quoted,
      active: quoteFilter === "quoted",
      onClick: () => {
        setStatusChip("all");
        setQuoteFilter((current) => (current === "quoted" ? null : "quoted"));
      },
    },
    {
      key: "countered",
      label: "Counters to answer",
      count: quoteCounts.countered,
      active: quoteFilter === "countered",
      onClick: () => {
        setStatusChip("all");
        setQuoteFilter((current) => (current === "countered" ? null : "countered"));
      },
    },
  ];

  const addCrane = () =>
    void navigate({
      to: "/app/fleet/new",
      search: { duplicate: undefined, vendorId: undefined },
    });

  return (
    <div className={enquiryPageClass(theme, "font-[450]")}>
      <div className="mb-4 flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          <PageBackButton className="mb-1 text-slate-500 hover:text-white" />
          <h1 className="enq-serif text-[28px] leading-tight font-medium tracking-tight text-white 2xl:text-[32px]">
            My fleet
          </h1>
          <p className="mt-1 text-[15px] text-slate-500">
            Keep each crane current so SML can offer it to customers.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <BulkCraneUpload />
          <BulkLoadCharts cranes={wholeFleet.data?.cranes ?? []} />
          <button type="button" className="btn-primary flex items-center gap-1.5 !py-2 !text-[14px]" onClick={addCrane}>
            <Plus className="size-4" aria-hidden />
            Add crane
          </button>
        </div>
      </div>

      {/* One-shot view: each count is also the filter for it. */}
      <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-4 xl:grid-cols-8">
        {tiles.map((tile) => (
          <button
            key={tile.key}
            type="button"
            onClick={tile.onClick}
            aria-pressed={tile.active}
            className={cn(
              "enq-card flex flex-col items-start gap-1 px-3.5 py-3 text-left transition-[border-color,scale] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.98]",
              tile.active && "!border-accent-500/60",
            )}
          >
            <span className="flex items-center gap-1.5 text-[13px] text-slate-500">
              {tile.dot ? <span className={cn("size-2 rounded-full", tile.dot)} aria-hidden /> : null}
              {tile.label}
            </span>
            <span className="text-[22px] leading-none font-semibold text-white tabular-nums">
              {fleet.isLoading ? "–" : tile.count}
            </span>
          </button>
        ))}
      </div>

      <section className="enq-card overflow-hidden">
        <div className="flex flex-wrap items-center gap-2 border-b border-ink-800 px-4 py-3">
          <div className="relative">
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-slate-500"
              aria-hidden
            />
            <input
              id="fleet-search"
              type="search"
              value={searchText}
              onChange={(event) => setSearchText(event.target.value)}
              placeholder="Name, serial, make, model or place"
              aria-label="Search your fleet"
              className="field-input h-9 w-72 py-0 pr-8 pl-8 text-[14px]"
            />
            {searchText ? (
              <button
                type="button"
                onClick={() => {
                  setSearchText("");
                  setQuery("");
                }}
                aria-label="Clear search"
                className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded p-1 text-slate-500 transition-colors hover:text-white"
              >
                <X className="size-3.5" aria-hidden />
              </button>
            ) : null}
          </div>
          <select
            value={typeOfCraneCode}
            onChange={(event) => setTypeOfCraneCode(event.target.value)}
            aria-label="Crane type"
            className="field-input h-9 w-auto py-0 text-[14px]"
          >
            <option value="">All crane types</option>
            {(reference.data?.craneTypes ?? []).map((type) => (
              <option key={type.code} value={type.code}>
                {type.name}
              </option>
            ))}
          </select>
          <select
            value={stateCode}
            onChange={(event) => setStateCode(event.target.value)}
            aria-label="State"
            className="field-input h-9 w-auto py-0 text-[14px]"
          >
            <option value="">All states</option>
            {(reference.data?.states ?? []).map((state) => (
              <option key={state.code} value={state.code}>
                {state.name}
              </option>
            ))}
          </select>
          <select
            value={sort}
            onChange={(event) => chooseSort(event.target.value as SortKey)}
            aria-label="Sort"
            className="field-input h-9 w-auto py-0 text-[14px]"
          >
            {SORT_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                Sort: {option.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            aria-pressed={showDeactivated}
            onClick={() => setShowDeactivated((show) => !show)}
            className={cn(
              "btn-secondary !h-9 !py-0 !text-[14px]",
              showDeactivated && "!border-accent-500/60 !text-white",
            )}
          >
            Deactivated ({inactiveCount})
          </button>
          {hasFilters ? (
            <button
              type="button"
              onClick={clearFilters}
              className="rounded-md px-2 py-1 text-[14px] font-medium text-accent-400 transition-colors hover:text-white"
            >
              Clear filters
            </button>
          ) : null}
          <p className="ml-auto text-[14px] text-slate-500 tabular-nums" aria-live="polite">
            {visibleCranes.length} of {shownCranes.length} cranes
          </p>
        </div>

        {actionError ? (
          <div className="space-y-2 px-5 pt-4 sm:px-6">
            {actionError ? (
              <div className="flex items-start gap-3">
                <Alert tone="error" title="Could not update the fleet">
                  {actionError}
                </Alert>
                <button
                  type="button"
                  aria-label="Dismiss error"
                  onClick={() => setActionError(null)}
                  className="mt-1 rounded p-1 text-slate-500 transition-colors hover:text-white"
                >
                  <X className="size-4" aria-hidden />
                </button>
              </div>
            ) : null}
          </div>
        ) : null}

        {!fleet.isLoading &&
        !fleet.isError &&
        activeCranes.length > 0 &&
        (needChartCount > 0 || needCheckCranes.length > 0 || noPinCount > 0 || quoteCounts.clash > 0) ? (
          <div className="flex flex-wrap items-center gap-2 border-b border-ink-800 bg-ink-900 px-4 py-2.5">
            <span className="enq-label mr-1">Needs attention</span>
            {needChartCount > 0 ? (
              <TodoChip
                active={todo === "missing-chart"}
                onClick={() =>
                  setTodo((current) => (current === "missing-chart" ? null : "missing-chart"))
                }
              >
                {needChartCount} {needChartCount === 1 ? "needs" : "need"} a load chart
              </TodoChip>
            ) : null}
            {needCheckCranes.length > 0 ? (
              <TodoChip
                active={todo === "needs-check"}
                onClick={() =>
                  setTodo((current) => (current === "needs-check" ? null : "needs-check"))
                }
              >
                {needCheckCranes.length}{" "}
                {needCheckCranes.length === 1 ? "needs" : "need"} a status check
              </TodoChip>
            ) : null}
            {noPinCount > 0 ? (
              <TodoChip
                active={todo === "no-pin"}
                onClick={() => setTodo((current) => (current === "no-pin" ? null : "no-pin"))}
              >
                {noPinCount} {noPinCount === 1 ? "has" : "have"} no map pin
              </TodoChip>
            ) : null}
            {quoteCounts.clash > 0 ? (
              <TodoChip
                active={quoteFilter === "clash"}
                onClick={() => setQuoteFilter((current) => (current === "clash" ? null : "clash"))}
              >
                {quoteCounts.clash} with a quote date clash
              </TodoChip>
            ) : null}
            {needCheckCranes.length > 0 ? (
              <button
                type="button"
                onClick={() => setConfirmAllOpen(true)}
                disabled={busy}
                className="btn-secondary ml-auto !py-1 !text-[13px]"
              >
                Confirm all statuses
              </button>
            ) : null}
          </div>
        ) : null}

        <div className="min-w-0">
          {fleet.isLoading ? (
            <FleetSkeleton />
          ) : fleet.isError ? (
            <div className="mx-auto max-w-xl p-6">
              <Alert tone="error" title="Could not load your fleet">
                {(fleet.error as Error).message}
              </Alert>
              <button
                type="button"
                onClick={() => void fleet.refetch()}
                className="btn-secondary mt-3 !py-1.5 !text-[14px]"
              >
                Retry
              </button>
            </div>
          ) : allCranes.length === 0 && !hasFilters ? (
            <div className="mx-auto flex max-w-sm flex-col items-center px-6 py-20 text-center">
              <span className="grid size-12 place-items-center rounded-full bg-ink-800 text-slate-500">
                <Plus className="size-5" strokeWidth={1.5} aria-hidden />
              </span>
              <p className="mt-4 text-[15px] text-slate-300">
                Add your first crane so SML can offer it to customers.
              </p>
              <button type="button" className="btn-primary mt-5 !text-[14px]" onClick={addCrane}>
                <Plus className="size-4" aria-hidden />
                Add crane
              </button>
            </div>
          ) : visibleCranes.length === 0 ? (
            <div className="mx-auto max-w-sm px-6 py-20 text-center">
              <p className="text-[15px] text-slate-300">No cranes match these filters.</p>
              {hasFilters ? (
                <button
                  type="button"
                  onClick={clearFilters}
                  className={cn(ROW_LINK, "mt-3")}
                >
                  Clear filters
                </button>
              ) : null}
            </div>
          ) : (
            <>
              <div className="hidden overflow-x-auto lg:block">
                <table className="w-full border-separate border-spacing-0 text-[15px] 2xl:text-[16px]">
                  <caption className="sr-only">Cranes in your fleet.</caption>
                  <thead>
                    <tr className="bg-ink-950">
                      <SortableTh column="name" sort={sort} dir={sortDir} onSort={toggleSort} className="pl-5">
                        Crane
                      </SortableTh>
                      <SortableTh column="status" sort={sort} dir={sortDir} onSort={toggleSort}>
                        Status
                      </SortableTh>
                      <SortableTh column="location" sort={sort} dir={sortDir} onSort={toggleSort}>
                        Location
                      </SortableTh>
                      <SortableTh column="confirmed" sort={sort} dir={sortDir} onSort={toggleSort} className="hidden xl:table-cell">
                        Last confirmed
                      </SortableTh>
                      <th scope="col" className={cn(TH, "hidden xl:table-cell")}>
                        Load chart
                      </th>
                      <SortableTh column="quotes" sort={sort} dir={sortDir} onSort={toggleSort}>
                        Live quotes
                      </SortableTh>
                      <th scope="col" className={TH}>
                        <span className="sr-only">Actions</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody className="[&>tr>td]:border-b [&>tr>td]:border-ink-800">
                    {visibleCranes.map((crane) => (
                      <FleetRow
                        key={crane.id}
                        crane={crane}
                        actions={actions}
                        onDeactivate={setDeactivating}
                        quotes={quotesByCrane.get(crane.id)}
                      />
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="divide-y divide-ink-800 lg:hidden">
                {visibleCranes.map((crane) => (
                  <MobileFleetRow
                    key={crane.id}
                    crane={crane}
                    actions={actions}
                    onDeactivate={setDeactivating}
                    quotes={quotesByCrane.get(crane.id)}
                  />
                ))}
              </div>
            </>
          )}
        </div>
      </section>

      {confirmAllOpen && needCheckCranes.length > 0 ? (
        <ConfirmAllDialog
          cranes={needCheckCranes}
          busy={confirmingAll}
          onClose={() => setConfirmAllOpen(false)}
          onConfirm={() => void confirmAll()}
        />
      ) : null}

      {deactivating ? (
        <DeactivateDialog
          crane={deactivating}
          onClose={() => setDeactivating(null)}
          onConfirm={() => {
            actions.onDeactivate(deactivating);
            setDeactivating(null);
          }}
        />
      ) : null}
    </div>
  );
}

/**
 * One row action, with the same success and failure handling for each.
 *
 * Kept as a hook rather than four copies of a mutation so a refusal — the 409
 * on a crane SML has booked, say — is reported the same way everywhere.
 */
function useRowAction({
  onDone,
  onError,
}: {
  onDone: () => void;
  onError: (message: string) => void;
}) {
  return useMutation({
    mutationFn: (input: { run: () => Promise<unknown>; success: string }) =>
      input.run().then(() => input.success),
    onSuccess: (message: string) => {
      onError("");
      toast.success(message);
      onDone();
    },
    onError: (error: unknown) => {
      onError(error instanceof Error ? error.message : "That action could not be completed.");
    },
  });
}

function CellFact({
  label,
  children,
  className,
}: {
  label: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("min-w-0", className)}>
      <dt className="enq-label">{label}</dt>
      <dd className="mt-1.5">{children}</dd>
    </div>
  );
}

function SortableTh({
  column,
  sort,
  dir,
  onSort,
  className,
  children,
}: {
  column: SortKey;
  sort: SortKey;
  dir: SortDir;
  onSort: (key: SortKey) => void;
  className?: string;
  children: ReactNode;
}) {
  const active = sort === column;
  const Icon = !active ? ArrowUpDown : dir === "asc" ? ArrowUp : ArrowDown;
  return (
    <th
      scope="col"
      aria-sort={active ? (dir === "asc" ? "ascending" : "descending") : "none"}
      className="p-0 text-left font-normal"
    >
      <button
        type="button"
        onClick={() => onSort(column)}
        className={cn(
          "inline-flex w-full items-center gap-1 px-3 py-2.5 text-left text-[13px] font-medium tracking-[0.06em] whitespace-nowrap uppercase transition-colors hover:text-white focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent-500 2xl:text-[14px]",
          active ? "text-white" : "text-slate-500",
          className,
        )}
      >
        {children}
        <Icon className={cn("size-3 shrink-0", !active && "opacity-60")} aria-hidden />
      </button>
    </th>
  );
}

function TodoChip({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        "shrink-0 rounded-full border px-2.5 py-1 text-[13px] whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-500",
        active
          ? "border-amber-500/40 bg-amber-500/15 text-amber-600"
          : "border-ink-700 bg-ink-850 text-slate-400 hover:text-slate-200",
      )}
    >
      {children}
    </button>
  );
}

function LocationCell({ crane }: { crane: Crane }) {
  return (
    <div className="min-w-0">
      <p className="flex items-start gap-1.5 text-slate-700">
        <MapPin className="mt-1 size-4 shrink-0 text-accent-400" aria-hidden />
        <span>
          {crane.currentLocation}
          {crane.state ? (
            <span className="text-slate-500">, {titleCase(crane.state.name)}</span>
          ) : null}
        </span>
      </p>
      {crane.locationUnverified ? (
        <p className="mt-0.5 text-[13px] text-amber-600 2xl:text-[14px]">No map pin</p>
      ) : null}
    </div>
  );
}

const PINCODE_RE = /^[1-9]\d{5}$/;

/**
 * The Location cell: where the crane is, plus the two things a vendor does
 * with it — confirm it is still right, or change it. Confirm re-stamps the
 * crane as checked without touching any data; Update opens a dialog for the
 * city, state and pincode (or a pasted Google Maps link). Cranes on an SML
 * contract are read-only.
 */
function LocationControl({ crane, actions }: { crane: Crane; actions: CraneActions }) {
  const reference = useQuery({
    queryKey: ["fleet", "reference-data"],
    queryFn: fetchReferenceData,
    staleTime: 5 * 60_000,
  });
  const [editor, setEditor] = useState(false);
  const [city, setCity] = useState("");
  const [stateCode, setStateCode] = useState("");
  const [pincode, setPincode] = useState("");
  // Set only when a Google Maps link supplied it; a hand-typed address leaves
  // the pin to the server so a stale pin is never saved against a new address.
  const [pin, setPin] = useState<{ latitude: number; longitude: number } | null>(null);
  const [mapsLink, setMapsLink] = useState("");
  const [linkNote, setLinkNote] = useState<{ text: string; failed: boolean } | null>(null);
  const [saving, setSaving] = useState(false);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (isSystemLocked(crane)) {
    return (
      <div title="Deployed to the booked RFQ site; turn off Deployed in the status editor to move it">
        <LocationCell crane={crane} />
      </div>
    );
  }

  const states = (reference.data?.states ?? []).map((state) => ({
    value: state.code,
    label: state.name,
  }));
  const pincodeValid = PINCODE_RE.test(pincode.trim());
  const canSave = city.trim().length >= 3 && stateCode !== "" && pincodeValid;

  const openEditor = () => {
    setCity(crane.currentLocation ?? "");
    setStateCode(crane.stateCode ?? "");
    setPincode(crane.pincode ?? "");
    setPin(null);
    setMapsLink("");
    setLinkNote(null);
    setError(null);
    setEditor(true);
  };

  const fillFromLink = async () => {
    setReading(true);
    setLinkNote(null);
    try {
      const { location } = await previewLocationFromLink(mapsLink.trim());
      if (location.currentLocation) setCity(location.currentLocation);
      if (location.stateCode) setStateCode(location.stateCode);
      if (location.pincode) setPincode(location.pincode);
      if (location.latitude !== null && location.longitude !== null) {
        setPin({ latitude: location.latitude, longitude: location.longitude });
      }
      setLinkNote({
        text: location.note ?? "Filled from the link. Check the details.",
        failed: false,
      });
    } catch (caught) {
      setLinkNote({
        text: caught instanceof Error ? caught.message : "That link could not be read.",
        failed: true,
      });
    } finally {
      setReading(false);
    }
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      // A quick update validates the whole status/location pair, so the status
      // goes across unchanged. A busy crane needs an availability date of today
      // or later; a stale one is refreshed rather than failing a pure location fix.
      const storedFrom = crane.availableFrom?.slice(0, 10) ?? "";
      // A status that keeps the date sends it again; a date that has gone by
      // (or a missing one where it is required) becomes today. The stored
      // status goes across unchanged — the derived one on screen may differ
      // while a booking covers or follows it.
      const availableFrom = keepsAvailableFrom(crane.storedStatus)
        ? storedFrom && storedFrom >= todayKey()
          ? storedFrom
          : needsAvailableFrom(crane.storedStatus) || storedFrom
            ? todayKey()
            : null
        : null;
      await actions.onQuickUpdate(crane, {
        currentStatus: crane.storedStatus,
        currentLocation: city.trim(),
        stateCode,
        pincode: pincode.trim() || null,
        ...(pin ?? {}),
        availableFrom,
      });
      toast.success("Location updated.");
      setEditor(false);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not update the location.");
    } finally {
      setSaving(false);
    }
  };

  // Nothing to confirm without a city and state; the vendor has to add them.
  const storedPincode = crane.pincode?.trim() ?? "";
  const canConfirm =
    Boolean(crane.currentLocation?.trim()) &&
    Boolean(crane.stateCode?.trim()) &&
    (storedPincode === "" || PINCODE_RE.test(storedPincode));

  return (
    <div className="min-w-0">
      <LocationCell crane={crane} />
      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px]">
        {canConfirm ? (
          <button
            type="button"
            onClick={() => actions.onConfirmLocation(crane)}
            disabled={actions.busy}
            className={ROW_LINK}
          >
            Confirm
          </button>
        ) : null}
        <button type="button" onClick={openEditor} className={ROW_LINK}>
          Update
        </button>
      </div>

      {editor ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setEditor(false);
          }}
          title={`Update location · ${crane.craneCode}`}
          description="Set the city, state and pincode, or fill them from a Google Maps link."
          className="sm:max-w-[560px]"
          footer={
            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                className="btn-secondary !py-1.5 !text-[13px]"
                onClick={() => setEditor(false)}
                disabled={saving}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn-primary !py-1.5 !text-[13px]"
                onClick={() => void save()}
                disabled={saving || !canSave}
              >
                {saving ? <Spinner /> : null}
                Save location
              </button>
            </div>
          }
        >
          <div className="space-y-4">
            <Field label="Google Maps link" htmlFor={`map-link-${crane.id}`} hint="Optional.">
              <div className="flex gap-2">
                <TextInput
                  id={`map-link-${crane.id}`}
                  value={mapsLink}
                  onChange={(value) => {
                    setMapsLink(value);
                    setLinkNote(null);
                  }}
                  placeholder="https://maps.app.goo.gl/…"
                  className="min-w-0 flex-1"
                />
                <button
                  type="button"
                  onClick={() => void fillFromLink()}
                  disabled={reading || mapsLink.trim() === ""}
                  className="btn-secondary shrink-0 !py-1.5 !text-[13px]"
                >
                  {reading ? <Spinner /> : null}
                  Fill
                </button>
              </div>
            </Field>

            {linkNote ? (
              <p className={cn("text-[13px]", linkNote.failed ? "text-red-600" : "text-slate-500")}>
                {linkNote.text}
              </p>
            ) : null}

            <Field label="State" htmlFor={`loc-state-${crane.id}`} required>
              <Select
                id={`loc-state-${crane.id}`}
                value={stateCode}
                onChange={(value) => {
                  // The city list depends on the state, so a new state needs a new city.
                  setStateCode(value);
                  setCity("");
                }}
                options={states}
                placeholder="Select a state"
              />
            </Field>

            <Field label="City" htmlFor={`loc-city-${crane.id}`} required>
              <CitySelect
                id={`loc-city-${crane.id}`}
                stateCode={stateCode}
                value={city}
                onChange={setCity}
              />
            </Field>

            <Field
              label="Pincode"
              htmlFor={`loc-pincode-${crane.id}`}
              required
              error={pincode.trim() !== "" && !pincodeValid ? "Enter a valid six-digit pincode." : null}
            >
              <TextInput
                id={`loc-pincode-${crane.id}`}
                value={pincode}
                onChange={setPincode}
                inputMode="numeric"
                placeholder="6 digits"
              />
            </Field>

            {error ? (
              <Alert tone="error" title="Location not updated">
                {error}
              </Alert>
            ) : null}
          </div>
        </Dialog>
      ) : null}
    </div>
  );
}

function FreshnessCell({
  crane,
  busy,
  onConfirm,
}: {
  crane: Crane;
  busy: boolean;
  onConfirm: () => void;
}) {
  if (needsStatusCheck(crane)) {
    const days = crane.freshness.daysSinceUpdate;
    return (
      <div className="min-w-0">
        <StatusPill tone="amber">Check due</StatusPill>
        <p className="mt-1 text-[13px] text-slate-500 2xl:text-[14px]">
          Not confirmed for {days} {days === 1 ? "day" : "days"}
        </p>
        <button type="button" onClick={onConfirm} disabled={busy} className={cn(ROW_LINK, "mt-1")}>
          Confirm
        </button>
      </div>
    );
  }

  return (
    <span className="text-slate-700">
      {lastConfirmedDateAge(crane.statusUpdatedAt, crane.freshness.daysSinceUpdate)}
      {crane.freshness.stale ? " · stale" : ""}
    </span>
  );
}

function LoadChartCell({
  crane,
  onUpload,
  onDownload,
}: {
  crane: Crane;
  onUpload: (file: File) => void;
  onDownload: () => void;
}) {
  if (crane.loadChart) {
    return (
      <button
        type="button"
        onClick={onDownload}
        title={`Download ${crane.loadChart.fileName}`}
        className={cn(ROW_LINK, "inline-flex items-center gap-1.5")}
      >
        <Check className="size-3.5 text-emerald-600" aria-hidden />
        Load chart
      </button>
    );
  }

  return (
    <label
      className={cn(
        // A dashed outline reads as "something to add"; it presses like a button.
        "inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-dashed border-ink-700 px-2 py-0.5 text-[13px] font-medium text-slate-600 2xl:text-[14px]",
        "transition-[color,border-color,transform] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97]",
        "hover:border-accent-500/60 hover:text-accent-400 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-accent-500",
      )}
    >
      <Upload className="size-3.5 shrink-0" aria-hidden />
      Add chart
      <input
        type="file"
        className="sr-only"
        accept=".pdf,.png,.jpg,.jpeg"
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) onUpload(file);
          event.target.value = "";
        }}
      />
    </label>
  );
}

function StatusControl({ crane, actions }: { crane: Crane; actions: CraneActions }) {
  const [editor, setEditor] = useState(false);
  const [draftStatus, setDraftStatus] = useState<string>(crane.storedStatus);
  const [draftDeployed, setDraftDeployed] = useState(crane.isDeployed);
  const [draftFrom, setDraftFrom] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const label = craneStatusLabel(crane.currentStatus);
  const tone = STATUS_TONES[crane.currentStatus];

  const openEditor = () => {
    setDraftStatus(crane.storedStatus);
    setDraftDeployed(crane.isDeployed);
    setDraftFrom(crane.availableFrom ? crane.availableFrom.slice(0, 10) : "");
    setError(null);
    setEditor(true);
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      await actions.onQuickUpdate(crane, {
        currentStatus: draftStatus,
        currentLocation: crane.currentLocation,
        stateCode: crane.stateCode,
        availableFrom: keepsAvailableFrom(draftStatus) ? draftFrom || null : null,
        isDeployed: isReservedStatus(draftStatus) && draftDeployed,
      });
      setEditor(false);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not update the status.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="min-w-0">
      <button
        type="button"
        aria-label={`Change status for ${crane.craneCode}`}
        onClick={openEditor}
        className="inline-flex items-center gap-1 rounded-sm transition-colors hover:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-500"
      >
        <StatusPill tone={tone}>{label}</StatusPill>
        <ChevronDown className="size-3.5 text-slate-500" aria-hidden />
      </button>

      {crane.isDeployed ? (
        <p className="mt-1 text-[13px] text-slate-500 2xl:text-[14px]">Deployed to {crane.currentLocation}</p>
      ) : null}
      {crane.availableFrom && keepsAvailableFrom(crane.storedStatus) ? (
        <p className="mt-1 text-[13px] text-slate-500 2xl:text-[14px]">From {formatDate(crane.availableFrom)}</p>
      ) : null}

      {editor ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setEditor(false);
          }}
          title={`Update status · ${crane.craneCode}`}
          description="The change is saved to your fleet immediately."
          className="sm:max-w-[480px]"
          footer={
            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                className="btn-secondary !py-1.5 !text-[13px]"
                onClick={() => setEditor(false)}
                disabled={saving}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn-primary !py-1.5 !text-[13px]"
                onClick={() => void save()}
                disabled={saving}
              >
                {saving ? <Spinner /> : null}
                Save status
              </button>
            </div>
          }
        >
          <div className="space-y-4">
            <Field label="Status" htmlFor={`crane-status-${crane.id}`}>
              <Select
                id={`crane-status-${crane.id}`}
                value={draftStatus}
                onChange={setDraftStatus}
                options={CRANE_STATUS_VALUES.map((status) => ({
                  value: status,
                  label: craneStatusLabel(status),
                }))}
                placeholder="Choose status"
              />
            </Field>

            {isReservedStatus(draftStatus) ? (
              <label className="flex items-start gap-2 text-[13px] text-slate-700">
                <input
                  type="checkbox"
                  checked={draftDeployed}
                  onChange={(event) => setDraftDeployed(event.target.checked)}
                  className="mt-0.5 size-4 accent-accent-500"
                />
                <span>
                  Deployed to the booked RFQ site
                  <span className="mt-0.5 block text-[13px] text-slate-500">
                    Turns on only for a booked crane and moves the crane to the RFQ's site.
                  </span>
                </span>
              </label>
            ) : null}

            {keepsAvailableFrom(draftStatus) ? (
              <Field
                label="Available from"
                htmlFor={`crane-available-${crane.id}`}
                required={needsAvailableFrom(draftStatus)}
                hint={needsAvailableFrom(draftStatus) ? "The date this crane becomes free. Today or later." : "Optional. The date it is back in service, if known."}
              >
                <DateInput
                  id={`crane-available-${crane.id}`}
                  value={draftFrom}
                  onChange={setDraftFrom}
                />
              </Field>
            ) : null}

            {error ? (
              <Alert tone="error" title="Status not updated">
                {error}
              </Alert>
            ) : null}
          </div>
        </Dialog>
      ) : null}
    </div>
  );
}

function RowMenu({
  crane,
  actions,
  onDeactivate,
}: {
  crane: Crane;
  actions: CraneActions;
  onDeactivate: (crane: Crane) => void;
}) {
  const navigate = useNavigate();
  const items: MenuItemSpec[] = [
    {
      label: "Edit",
      icon: <Pencil className="size-4" aria-hidden />,
      onSelect: () =>
        void navigate({ to: "/app/fleet/$craneId/edit", params: { craneId: crane.id } }),
    },
    {
      label: "Duplicate",
      icon: <Copy className="size-4" aria-hidden />,
      onSelect: () => actions.onDuplicate(crane),
    },
    {
      label: "Confirm current status",
      icon: <Check className="size-4" aria-hidden />,
      onSelect: () => actions.onConfirm(crane),
      disabled: actions.busy,
    },
    crane.isActive
      ? { label: "Deactivate", tone: "danger", onSelect: () => onDeactivate(crane) }
      : { label: "Reactivate", onSelect: () => actions.onReactivate(crane) },
  ];

  return <Menu label={`Actions for ${crane.craneCode}`} items={items} variant="ghost" />;
}

function CraneIdentity({ crane }: { crane: Crane }) {
  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-center gap-2">
        <Link
          to="/app/fleet/$craneId"
          params={{ craneId: crane.id }}
          className="font-semibold text-white hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-500"
        >
          <CraneCode code={crane.craneCode} />{crane.serialRegistrationNo}
        </Link>
        {!crane.isActive ? (
          <StatusPill tone="muted">Deactivated</StatusPill>
        ) : null}
      </div>
      <p className="truncate text-[14px] text-slate-700 2xl:text-[15px]">
        {craneName(crane)} · {crane.yom}
      </p>
      {crane.modelReviewNote ? (
        <p className="truncate text-[13px] font-medium text-amber-600" title={crane.modelReviewNote}>
          {crane.modelReviewNote}
        </p>
      ) : null}
      <p className="text-[14px] text-slate-500 2xl:text-[15px]">
        {craneTypeLabel(crane.typeOfCrane?.name ?? crane.typeOfCraneCode)} ·{" "}
        <span className="font-semibold text-white tabular-nums">{formatCapacityT(crane.capacityT)}</span>
      </p>
    </div>
  );
}

/** How many live RFQs the crane is quoted on, opening its page; a dash when none. */
function QuotesCell({ quotes }: { quotes: VendorCraneQuotes | undefined }) {
  if (!quotes) return <span className="text-slate-500">—</span>;
  const counters = quotes.quotes.filter(counterAwaitingVendor).length;
  const best = Math.max(...quotes.quotes.map((quote) => quote.latest.dailyRate));
  return (
    <Link
      to="/app/fleet/$craneId"
      params={{ craneId: quotes.crane.id }}
      hash="quotes"
      className="group block"
      aria-label={`${quotes.quotes.length} live RFQ quotes for ${quotes.crane.serialRegistrationNo}`}
    >
      <span className="inline-flex items-center rounded-md bg-accent-500/10 px-2 py-0.5 text-[14px] font-semibold text-accent-400 tabular-nums transition-colors group-hover:bg-accent-500/20">
        {quotes.quotes.length} RFQ{quotes.quotes.length === 1 ? "" : "s"}
      </span>
      <span className="block text-[13px] text-slate-500 tabular-nums">
        top {formatInr(best, 0)}/day
      </span>
      {counters > 0 ? (
        <span className="block text-[13px] font-medium text-amber-700">
          {counters} counter{counters === 1 ? "" : "s"} to answer
        </span>
      ) : null}
    </Link>
  );
}

function FleetRow({
  crane,
  actions,
  onDeactivate,
  quotes,
}: {
  crane: Crane;
  actions: CraneActions;
  onDeactivate: (crane: Crane) => void;
  quotes: VendorCraneQuotes | undefined;
}) {
  const navigate = useNavigate();
  // The whole row opens the crane, except clicks on its own controls and on
  // dialogs/menus portaled out of it (React still bubbles those to the row).
  const openCrane = (event: MouseEvent<HTMLTableRowElement>) => {
    const target = event.target as HTMLElement;
    if (!event.currentTarget.contains(target)) return;
    if (target.closest("a, button, input, select, textarea, label")) return;
    if (window.getSelection()?.toString()) return;
    void navigate({ to: "/app/fleet/$craneId", params: { craneId: crane.id } });
  };
  return (
    <tr
      className={cn("fiori-row cursor-pointer", !crane.isActive && "opacity-60")}
      onClick={openCrane}
    >
      <td className={cn(ROW_TD, "pl-5")}>
        <CraneIdentity crane={crane} />
      </td>
      <td className={ROW_TD}>
        <StatusControl crane={crane} actions={actions} />
      </td>
      <td className={ROW_TD}>
        <LocationControl crane={crane} actions={actions} />
      </td>
      <td className={cn(ROW_TD, "hidden xl:table-cell")}>
        <FreshnessCell
          crane={crane}
          busy={actions.busy}
          onConfirm={() => actions.onConfirm(crane)}
        />
      </td>
      <td className={cn(ROW_TD, "hidden xl:table-cell")}>
        <LoadChartCell
          crane={crane}
          onUpload={(file) => actions.onUploadChart(crane, file)}
          onDownload={() => actions.onDownloadChart(crane)}
        />
      </td>
      <td className={ROW_TD}>
        <QuotesCell quotes={quotes} />
      </td>
      <td className={cn(ROW_TD, "pr-4 text-right")}>
        <RowMenu crane={crane} actions={actions} onDeactivate={onDeactivate} />
      </td>
    </tr>
  );
}

function MobileFleetRow({
  crane,
  actions,
  onDeactivate,
  quotes,
}: {
  crane: Crane;
  actions: CraneActions;
  onDeactivate: (crane: Crane) => void;
  quotes: VendorCraneQuotes | undefined;
}) {
  return (
    <div className={cn("px-5 py-4 sm:px-6", !crane.isActive && "opacity-60")}>
      <div className="flex items-start justify-between gap-3">
        <CraneIdentity crane={crane} />
        <RowMenu crane={crane} actions={actions} onDeactivate={onDeactivate} />
      </div>
      <dl className="mt-4 grid gap-x-6 gap-y-4 border-t border-ink-800 pt-4 sm:grid-cols-2">
        <CellFact label="Status">
          <StatusControl crane={crane} actions={actions} />
        </CellFact>
        <CellFact label="Load chart">
          <LoadChartCell
            crane={crane}
            onUpload={(file) => actions.onUploadChart(crane, file)}
            onDownload={() => actions.onDownloadChart(crane)}
          />
        </CellFact>
        <CellFact label="Location" className="sm:col-span-2">
          <LocationControl crane={crane} actions={actions} />
        </CellFact>
        <CellFact label="Quotes" className="sm:col-span-2">
          <QuotesCell quotes={quotes} />
        </CellFact>
        <CellFact label="Last confirmed" className="sm:col-span-2">
          <FreshnessCell
            crane={crane}
            busy={actions.busy}
            onConfirm={() => actions.onConfirm(crane)}
          />
        </CellFact>
      </dl>
    </div>
  );
}

function ConfirmAllDialog({
  cranes,
  busy,
  onClose,
  onConfirm,
}: {
  cranes: Crane[];
  busy: boolean;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const shown = cranes.slice(0, 6).map((crane) => craneCodeText(crane.craneCode, crane.serialRegistrationNo));
  const extra = cranes.length - shown.length;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title="Confirm crane details"
      description="This re-stamps the status and location as checked. It does not change either value."
      className="sm:max-w-[520px]"
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          <button
            type="button"
            className="btn-secondary !py-1.5 !text-[13px]"
            onClick={onClose}
            disabled={busy}
          >
            Cancel
          </button>
          <button
            type="button"
            className="btn-primary !py-1.5 !text-[13px]"
            onClick={onConfirm}
            disabled={busy}
          >
            {busy ? <Spinner /> : null}
            Confirm {cranes.length} {cranes.length === 1 ? "crane" : "cranes"}
          </button>
        </div>
      }
    >
      <p className="text-[15px] leading-6 text-slate-400">
        Confirm that the status and location are still right for these cranes.
      </p>
      <ul className="mt-3 enq-value-mono space-y-1 text-[13px]">
        {shown.map((serial) => (
          <li key={serial}>{serial}</li>
        ))}
        {extra > 0 ? <li>and {extra} more</li> : null}
      </ul>
    </Dialog>
  );
}

function DeactivateDialog({
  crane,
  onClose,
  onConfirm,
}: {
  crane: Crane;
  onClose: () => void;
  onConfirm: () => void;
}) {
  // A booked crane cannot be deactivated (the server refuses it too), so check
  // before offering the button.
  const upcoming = useQuery({
    queryKey: ["crane", crane.id, "upcoming-reservations"],
    queryFn: () => getUpcomingReservations(crane.id),
  });
  const booking = upcoming.data?.reservations
    .filter((reservation) => reservation.type === "BOOKED")
    .sort((a, b) => b.endDate.localeCompare(a.endDate))[0];

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={booking ? `${crane.craneCode} is booked` : `Deactivate ${crane.craneCode}?`}
      description={
        booking
          ? `It is booked until ${formatDate(booking.endDate)}, so it can't be deactivated yet.`
          : "It stays in your records and can be reactivated later. SML will stop offering it."
      }
      className="sm:max-w-[480px]"
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className="btn-secondary !py-1.5 !text-[13px]" onClick={onClose}>
            {booking ? "Close" : "Cancel"}
          </button>
          {booking ? null : (
            <button
              type="button"
              className="btn-primary !py-1.5 !text-[13px]"
              onClick={onConfirm}
              disabled={upcoming.isPending}
            >
              Deactivate
            </button>
          )}
        </div>
      }
    >
      <p className="enq-value-mono text-[13px]"><CraneCode code={crane.craneCode} />{crane.serialRegistrationNo}</p>
    </Dialog>
  );
}

function FleetSkeleton() {
  return (
    <div className="divide-y divide-ink-800 border-t border-ink-800" aria-busy="true" aria-label="Loading cranes">
      {Array.from({ length: 6 }).map((_, index) => (
        <div key={index} className="flex animate-pulse items-center gap-8 px-6 py-5 motion-reduce:animate-none">
          <div className="min-w-0 flex-1 space-y-2">
            <div className="h-3.5 w-44 rounded bg-ink-800" />
            <div className="h-3 w-28 rounded bg-ink-800" />
          </div>
          <div className="hidden h-6 w-24 rounded-full bg-ink-800 lg:block" />
          <div className="hidden h-3 w-40 rounded bg-ink-800 lg:block" />
          <div className="hidden h-3 w-28 rounded bg-ink-800 lg:block" />
          <div className="hidden h-3 w-20 rounded bg-ink-800 lg:block" />
        </div>
      ))}
    </div>
  );
}
