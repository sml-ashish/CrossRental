import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useRouterState, useSearch } from "@tanstack/react-router";
import {
  ArrowUpRight,
  ChevronDown,
  Mail,
  RefreshCw,
  Search,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Dialog } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { DateInput, Field, Select, TextInput } from "@/components/ui/form";
import { PageBackButton } from "@/components/ui/page-back-button";
import { Skeleton } from "@/components/ui/skeleton";
import { RequestCraneDialog } from "@/components/request-crane-dialog";
import {
  EMPTY_FILTERS,
  addDays,
  bookingLine,
  bookingsWithin,
  classifyRange,
  defaultRange,
  diffDays,
  formatDay,
  formatDayFull,
  groupByAvailability,
  isDay,
  matchesFilters,
  presetsFor,
  splitRange,
  todayKey,
  type AvailabilityFilters,
  type ClassifiedCrane,
  type DaySegment,
  type RangeAvailability,
} from "@/lib/availability";
import {
  DAY_STATE_LABELS,
  DAY_STATE_TONES,
  DAY_STATES,
  getBookingCalendar,
  type CalendarView,
  type CalendarCrane,
} from "@/lib/calendar";
import { cn } from "@/lib/cn";
import { craneTypeLabel, formatCapacityT } from "@/lib/format";
import { useTheme } from "@/lib/theme";
import { enquiryPageClass } from "@/lib/enquiryLayout";

/**
 * Crane availability — "which cranes are free between these dates?".
 *
 * A salesperson is on the phone with a request. The page answers it in one
 * screen: pick the dates, optionally narrow by type and capacity, and read down
 * three groups — free the whole time, free for part of it, not available. Each
 * row carries a plain sentence as well as a strip, so the answer survives both
 * a colour-blind reader and a screen reader.
 *
 * The day grid and the timeline toggle that lived here before answered a
 * different question ("what happens on the 14th") and needed a legend to read.
 * This page has one question and one answer.
 *
 * Everything is read-only. The API caps a calendar request at 92 days, so a
 * longer custom period is fetched in consecutive chunks and merged.
 */

const SEARCH_DEBOUNCE_MS = 220;

type Focus = "all" | "whole" | "part" | "none";

const TOOL_BUTTON =
  "inline-flex h-8 items-center gap-1.5 rounded-md border border-ink-800 bg-ink-900 px-2.5 text-[14px] font-medium text-slate-700 transition-colors hover:border-ink-700 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-500 2xl:h-9 2xl:text-[15px]";

interface ViewState {
  from: string;
  to: string;
  filters: AvailabilityFilters;
}

function text(value: unknown): string {
  if (typeof value === "string") return value.trim();
  // The router parses query values as JSON, so `?min=250` arrives as a number.
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}

function parseView(search: Record<string, unknown>, today: string): ViewState {
  const fallback = defaultRange(today);
  const from = isDay(text(search.from)) ? text(search.from) : fallback.from;
  const rawTo = isDay(text(search.to)) ? text(search.to) : addDays(from, 29);
  const to = rawTo < from ? addDays(from, 29) : rawTo;
  return {
    from,
    to,
    filters: {
      ...EMPTY_FILTERS,
      type: text(search.type),
      min: text(search.min),
      max: text(search.max),
      state: text(search.state),
      city: text(search.city),
      vendorId: text(search.vendorId),
      minFreeDays: text(search.minFreeDays),
      q: text(search.q),
      sort: (text(search.sort) || "capacity-asc") as AvailabilityFilters["sort"],
    },
  };
}

function toSearch(view: ViewState): Record<string, string | number> {
  const search: Record<string, string | number> = { from: view.from, to: view.to };
  const filters = view.filters;
  if (filters.type) search.type = filters.type;
  if (filters.min) search.min = Number(filters.min);
  if (filters.max) search.max = Number(filters.max);
  if (filters.state) search.state = filters.state;
  if (filters.city) search.city = filters.city;
  if (filters.vendorId) search.vendorId = filters.vendorId;
  if (filters.minFreeDays) search.minFreeDays = Number(filters.minFreeDays);
  if (filters.q) search.q = filters.q;
  if (filters.sort && filters.sort !== "capacity-asc") search.sort = filters.sort;
  return search;
}

function keyOf(search: Record<string, unknown>): string {
  return Object.keys(search)
    .sort()
    .map((key) => `${key}=${String(search[key] ?? "")}`)
    .join("&");
}

/** One response from one or more 92-day chunks, keyed by crane. */
function mergeCalendars(calendars: CalendarView[]): CalendarView {
  const byId = new Map<string, CalendarCrane>();
  for (const calendar of calendars) {
    for (const crane of calendar.cranes) {
      const existing = byId.get(crane.craneId);
      if (existing) {
        existing.days = [...existing.days, ...crane.days].sort((a, b) =>
          a.date.localeCompare(b.date),
        );
      } else {
        byId.set(crane.craneId, { ...crane, days: [...crane.days] });
      }
    }
  }
  return {
    from: calendars[0]?.from ?? "",
    to: calendars[calendars.length - 1]?.to ?? "",
    days: calendars[0]?.days ?? [],
    cranes: [...byId.values()],
  };
}

export function BookingCalendarPage() {
  const { theme } = useTheme();
  const today = todayKey();
  const routeSearch = useSearch({ strict: false }) as Record<string, unknown>;
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const navigate = useNavigate();

  const [view, setView] = useState<ViewState>(() => parseView(routeSearch, today));
  const [query, setQuery] = useState(view.filters.q);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [showNotAvailable, setShowNotAvailable] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [focus, setFocus] = useState<Focus>("all");
  // Explains any automatic correction (a negative number, a reversed period)
  // instead of applying it silently.
  const [notice, setNotice] = useState<string | null>(null);

  // ---- URL is the view -----------------------------------------------------
  const routeKey = keyOf(routeSearch);
  const lastRouteKey = useRef(routeKey);
  const lastWrittenKey = useRef<string | null>(null);

  useEffect(() => {
    if (routeKey === lastRouteKey.current) return;
    lastRouteKey.current = routeKey;
    if (routeKey === lastWrittenKey.current) return;
    const next = parseView(routeSearch, today);
    setView(next);
    setQuery(next.filters.q);
  }, [routeKey, routeSearch, today]);

  useEffect(() => {
    if (pathname !== "/app/bookings") return;
    const search = toSearch(view);
    lastWrittenKey.current = keyOf(search);
    void navigate({ to: "/app/bookings", search, replace: true });
  }, [view, pathname, navigate]);

  // Typing stays local until it settles, so the list is not rebuilt per key.
  useEffect(() => {
    setQuery(view.filters.q);
  }, [view.filters.q]);
  useEffect(() => {
    if (query === view.filters.q) return;
    const timer = window.setTimeout(() => {
      setView((previous) => ({ ...previous, filters: { ...previous.filters, q: query } }));
      setExpandedId(null);
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [query, view.filters.q]);

  // ---- Calendar ------------------------------------------------------------
  const chunks = useMemo(() => splitRange(view.from, view.to), [view.from, view.to]);
  const calendar = useQuery({
    queryKey: ["availability", view.from, view.to],
    queryFn: async () => {
      const parts: CalendarView[] = [];
      for (const chunk of chunks) {
        const response = await getBookingCalendar(chunk);
        parts.push(response.calendar);
      }
      return mergeCalendars(parts);
    },
  });

  const cranes = useMemo(() => calendar.data?.cranes ?? [], [calendar.data]);
  const classified = useMemo(
    () =>
      cranes
        .filter((crane) => matchesFilters(crane, view.filters, { from: view.from, to: view.to }))
        .map((crane) => ({ crane, availability: classifyRange(crane, view.from, view.to) })),
    [cranes, view.filters, view.from, view.to],
  );
  const groups = useMemo(
    () => groupByAvailability(classified, view.filters.sort),
    [classified, view.filters.sort],
  );
  const freeCount = groups.whole.length + groups.part.length;

  const types = useMemo(() => {
    const map = new Map<string, string>();
    for (const crane of cranes) map.set(crane.craneTypeCode, crane.craneTypeName);
    return [...map.entries()]
      .map(([value, label]) => ({ value, label }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [cranes]);

  const states = useMemo(() => {
    const map = new Map<string, string>();
    for (const crane of cranes) map.set(crane.stateCode, crane.stateName);
    return [...map.entries()]
      .map(([value, label]) => ({ value, label }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [cranes]);

  const cities = useMemo(
    () =>
      [...new Set(cranes.map((crane) => crane.currentLocation).filter(Boolean))]
        .sort((a, b) => a.localeCompare(b))
        .map((city) => ({ value: city, label: city })),
    [cranes],
  );

  const vendors = useMemo(() => {
    const map = new Map<string, string>();
    for (const crane of cranes) map.set(crane.vendorId, crane.vendorName);
    return [...map.entries()]
      .map(([value, label]) => ({ value, label }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [cranes]);

  const presets = useMemo(() => presetsFor(today), [today]);

  // ---- Handlers ------------------------------------------------------------
  const setRange = useCallback(
    (from: string, to: string) => {
      if (to < from) {
        // The period would invert; push To out by the same length and say so.
        const keepLength = Math.max(0, diffDays(view.from, view.to));
        const nextTo = addDays(from, keepLength);
        setView((previous) => ({ ...previous, from, to: nextTo }));
        setNotice(`To can't be before From — To was moved to ${formatDay(nextTo)} to keep the period valid.`);
      } else {
        setView((previous) => ({ ...previous, from, to }));
        setNotice(null);
      }
      setExpandedId(null);
    },
    [view.from, view.to],
  );

  const setFrom = useCallback(
    (value: string) => {
      if (!isDay(value)) return;
      if (value > view.to) {
        const keepLength = Math.max(0, diffDays(view.from, view.to));
        const nextTo = addDays(value, keepLength);
        setView((previous) => ({ ...previous, from: value, to: nextTo }));
        setNotice(`From can't be after To — To was moved to ${formatDay(nextTo)} to keep the period valid.`);
      } else {
        setView((previous) => ({ ...previous, from: value }));
        setNotice(null);
      }
      setExpandedId(null);
    },
    [view.from, view.to],
  );

  const setTo = useCallback(
    (value: string) => {
      if (!isDay(value)) return;
      if (value < view.from) {
        // The period would invert; pull From back and say so.
        setView((previous) => ({ ...previous, from: value, to: value }));
        setNotice(`To can't be before From — From was moved to ${formatDay(value)} to keep the period valid.`);
      } else {
        setView((previous) => ({ ...previous, to: value }));
        setNotice(null);
      }
      setExpandedId(null);
    },
    [view.from, view.to],
  );

  const setFilter = useCallback(<K extends keyof AvailabilityFilters>(key: K, value: AvailabilityFilters[K]) => {
    setView((previous) => ({ ...previous, filters: { ...previous.filters, [key]: value } }));
    setExpandedId(null);
  }, []);

  /** Numeric filters keep digits only — but say so when they correct the input. */
  const setDigitsFilter = useCallback(
    (key: "min" | "max" | "minFreeDays") => (value: string) => {
      const cleaned = value.replace(/[^0-9]/g, "");
      setFilter(key, cleaned);
      if (value !== cleaned) {
        setNotice(
          value.includes("-")
            ? cleaned
              ? `A negative value isn't allowed — showing ${cleaned} instead.`
              : "A negative value isn't allowed — the filter was cleared."
            : "Only digits are allowed in this filter.",
        );
      } else {
        setNotice(null);
      }
    },
    [setFilter],
  );

  const clearFilters = useCallback(() => {
    setQuery("");
    setView((previous) => ({ ...previous, filters: { ...EMPTY_FILTERS } }));
    setExpandedId(null);
    setFocus("all");
    setNotice(null);
  }, []);

  const activeFilters = Boolean(
    view.filters.type ||
      view.filters.min ||
      view.filters.max ||
      view.filters.state ||
      view.filters.city ||
      view.filters.vendorId ||
      view.filters.minFreeDays ||
      view.filters.q ||
      (view.filters.sort && view.filters.sort !== "capacity-asc"),
  );

  const rangeProse = `${formatDay(view.from)} to ${formatDay(view.to)}`;
  const filterCount = [
    view.filters.type,
    view.filters.min,
    view.filters.max,
    view.filters.state,
    view.filters.city,
    view.filters.vendorId,
    view.filters.minFreeDays,
    view.filters.sort && view.filters.sort !== "capacity-asc" ? view.filters.sort : "",
  ].filter(Boolean).length;

  const focusTabs: Array<{ value: Focus; label: string; count: number }> = [
    { value: "all", label: "All", count: classified.length },
    { value: "whole", label: "Whole period", count: groups.whole.length },
    { value: "part", label: "Part period", count: groups.part.length },
    { value: "none", label: "Not available", count: groups.none.length },
  ];

  const toggleExpanded = useCallback((craneId: string) => {
    setExpandedId((previous) => (previous === craneId ? null : craneId));
  }, []);

  const groupProps = { expandedId, view, onToggle: toggleExpanded };
  const focusEmpty =
    focus === "whole" ? groups.whole.length === 0 : focus === "part" ? groups.part.length === 0 : focus === "none" ? groups.none.length === 0 : classified.length === 0;

  return (
    <div className={enquiryPageClass(theme, "font-[450]")}>
      {/* header: same type and spacing as the enquiry list */}
      <div className="mb-4 flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          <PageBackButton className="mb-1 text-slate-500 hover:text-white" />
          <h1 className="enq-serif text-[28px] leading-tight font-medium tracking-tight text-white 2xl:text-[32px]">
            Crane schedule
          </h1>
        </div>
        <p className="text-[15px] text-slate-500 2xl:text-[16px]" aria-live="polite">
          {freeCount} {freeCount === 1 ? "crane" : "cranes"} available · {rangeProse}
        </p>
      </div>

      <section
        className="rounded-2xl border border-ink-800 bg-ink-900 shadow-[0_1px_2px_rgba(16,24,40,0.04)]"
        aria-label="Cranes by availability"
      >
        {/* toolbar: groups on the left, dates, search and filters on the right */}
        <div className="flex flex-wrap items-center gap-2 px-4 pt-4 2xl:px-5 2xl:pt-5">
          <div
            role="tablist"
            aria-label="Show cranes by availability"
            className="flex items-center gap-0.5 overflow-x-auto rounded-lg bg-ink-950 p-0.5"
          >
            {focusTabs.map((item) => {
              const active = focus === item.value;
              return (
                <button
                  key={item.value}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setFocus(item.value)}
                  className={cn(
                    "inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-[14px] whitespace-nowrap transition-colors 2xl:h-8 2xl:text-[15px]",
                    active
                      ? "bg-ink-900 font-medium text-white shadow-[0_1px_2px_rgba(16,24,40,0.08)] ring-1 ring-ink-800"
                      : "text-slate-600 hover:text-white",
                  )}
                >
                  {item.label}
                  <span className="text-slate-500 tabular-nums">{calendar.isPending ? "–" : item.count}</span>
                </button>
              );
            })}
          </div>

          <div className="ml-auto flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1.5">
              <label htmlFor="availability-from" className="sr-only">From</label>
              <DateInput
                id="availability-from"
                value={view.from}
                onChange={setFrom}
                className="h-8 w-[150px] py-0 text-[14px] 2xl:h-9 2xl:text-[15px]"
              />
              <span className="text-slate-500" aria-hidden>–</span>
              <label htmlFor="availability-to" className="sr-only">To</label>
              <DateInput
                id="availability-to"
                value={view.to}
                onChange={setTo}
                className="h-8 w-[150px] py-0 text-[14px] 2xl:h-9 2xl:text-[15px]"
              />
            </div>
            <div className="relative">
              <label htmlFor="availability-q" className="sr-only">Search crane or vendor</label>
              <Search
                className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-slate-500"
                aria-hidden
              />
              <input
                id="availability-q"
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search crane, vendor or city"
                className="field-input h-8 w-56 py-0 pr-7 pl-8 text-[14px] 2xl:h-9 2xl:w-64 2xl:text-[15px]"
              />
              {query ? (
                <button
                  type="button"
                  onClick={() => setQuery("")}
                  aria-label="Clear search"
                  className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded p-0.5 text-slate-500 hover:text-white"
                >
                  <X className="size-3.5" aria-hidden />
                </button>
              ) : null}
            </div>
            <button
              type="button"
              aria-expanded={filtersOpen}
              aria-controls="availability-filters"
              onClick={() => setFiltersOpen((open) => !open)}
              className={cn(TOOL_BUTTON, filtersOpen && "border-ink-700 text-white")}
            >
              <SlidersHorizontal className="size-3.5" aria-hidden />
              Filters
              {filterCount > 0 ? (
                <span className="rounded-full bg-accent-500 px-1.5 text-[12px] leading-[18px] font-semibold text-[#ffffff] tabular-nums">
                  {filterCount}
                </span>
              ) : null}
            </button>
            {activeFilters ? (
              <button type="button" onClick={clearFilters} className={TOOL_BUTTON}>
                Clear
              </button>
            ) : null}
          </div>
        </div>

        {notice ? (
          <p role="status" className="px-4 pt-2 text-[13px] text-amber-400 2xl:px-5">
            {notice}
          </p>
        ) : null}

        <Dialog
          open={filtersOpen}
          onOpenChange={setFiltersOpen}
          title={
            <span className="enq-serif block text-[22px] leading-tight font-semibold text-white">
              Filters
            </span>
          }
          description={<span className="text-[14px] text-slate-500 2xl:text-[15px]">Narrow the cranes and pick a period.</span>}
          viewportClassName="sm:items-stretch sm:justify-end sm:p-0"
          className="transition-transform duration-200 ease-out data-[ending-style]:translate-x-full data-[starting-style]:translate-x-full motion-reduce:transition-none sm:h-[100dvh] sm:max-h-[100dvh] sm:max-w-[440px] sm:rounded-none sm:border-0 sm:border-l"
          footer={
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={clearFilters}
                disabled={!activeFilters}
                className="btn-secondary !py-2 !text-[15px] 2xl:!text-[16px]"
              >
                Clear all
              </button>
              <button
                type="button"
                onClick={() => setFiltersOpen(false)}
                className="btn-primary btn-gradient !py-2 !text-[15px] 2xl:!text-[16px]"
              >
                Show {freeCount} {freeCount === 1 ? "crane" : "cranes"}
              </button>
            </div>
          }
        >
          <div id="availability-filters" className="enq-form font-[450]">
            {notice ? (
              <p role="status" className="mb-3 text-[13px] text-amber-400">
                {notice}
              </p>
            ) : null}
            <p className="mb-2 text-[14px] font-medium text-slate-600 2xl:text-[15px]">Period</p>
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Quick date ranges">
              {presets.map((preset) => {
                const selected = view.from === preset.from && view.to === preset.to;
                return (
                  <button
                    key={preset.key}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => setRange(preset.from, preset.to)}
                    className={cn(
                      "rounded-full border px-3 py-1 text-[14px] font-medium transition-colors duration-150 2xl:text-[15px]",
                      selected
                        ? "border-emerald-600 bg-emerald-500/10 text-white"
                        : "border-ink-800 bg-ink-900 text-slate-600 hover:border-ink-700 hover:text-white",
                    )}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
            <div className="mt-5 grid grid-cols-1 gap-4">
              <Field label="Crane type" htmlFor="availability-type">
                <Select
                  id="availability-type"
                  value={view.filters.type}
                  onChange={(value) => setFilter("type", value)}
                  placeholder="Any type"
                  options={types}
                />
              </Field>
              <Field label="Min. capacity (T)" htmlFor="availability-min">
                <TextInput
                  id="availability-min"
                  type="number"
                  value={view.filters.min ?? ""}
                  onChange={setDigitsFilter("min")}
                  placeholder="Any"
                  inputMode="numeric"
                />
              </Field>
              <Field label="Max capacity (T)" htmlFor="availability-max">
                <TextInput
                  id="availability-max"
                  type="number"
                  value={view.filters.max ?? ""}
                  onChange={setDigitsFilter("max")}
                  placeholder="Any"
                  inputMode="numeric"
                />
              </Field>
              <Field label="State" htmlFor="availability-state">
                <Select
                  id="availability-state"
                  value={view.filters.state}
                  onChange={(value) => setFilter("state", value)}
                  placeholder="Any state"
                  options={states}
                />
              </Field>
              <Field label="City" htmlFor="availability-city">
                <Select
                  id="availability-city"
                  value={view.filters.city ?? ""}
                  onChange={(value) => setFilter("city", value)}
                  placeholder="Any city"
                  options={cities}
                />
              </Field>
              <Field label="Vendor" htmlFor="availability-vendor">
                <Select
                  id="availability-vendor"
                  value={view.filters.vendorId ?? ""}
                  onChange={(value) => setFilter("vendorId", value)}
                  placeholder="Any vendor"
                  options={vendors}
                />
              </Field>
              <Field label="Available days at least" htmlFor="availability-free-days">
                <TextInput
                  id="availability-free-days"
                  type="number"
                  value={view.filters.minFreeDays ?? ""}
                  onChange={setDigitsFilter("minFreeDays")}
                  placeholder="Any"
                  inputMode="numeric"
                />
              </Field>
              <Field label="Sort by" htmlFor="availability-sort">
                <Select
                  id="availability-sort"
                  value={view.filters.sort ?? "capacity-asc"}
                  onChange={(value) => setFilter("sort", value as AvailabilityFilters["sort"])}
                  placeholder="Smallest first"
                  options={[
                    { value: "capacity-asc", label: "Smallest first" },
                    { value: "capacity-desc", label: "Largest first" },
                    { value: "crane", label: "Crane name" },
                    { value: "vendor", label: "Vendor name" },
                  ]}
                />
              </Field>
            </div>
          </div>
        </Dialog>

        {/* legend */}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 pt-3 text-[13px] text-slate-500 2xl:px-5 2xl:text-[14px]">
          {DAY_STATES.map((state) => (
            <span key={state} className="inline-flex items-center gap-1.5">
              <span className={cn("size-2 rounded-sm", DAY_STATE_TONES[state])} aria-hidden />
              {DAY_STATE_LABELS[state]}
            </span>
          ))}
        </div>

        <div className="mt-4 border-t border-ink-800" />

        {calendar.isPending ? (
          <LoadingRows />
        ) : calendar.isError ? (
          <div className="p-5">
            <Alert tone="error" title="Could not load crane availability">
              <p>The calendar could not be read for these dates. Nothing has changed; try again.</p>
              <button
                type="button"
                onClick={() => void calendar.refetch()}
                className="mt-2 inline-flex items-center gap-1.5 rounded-md border border-red-200 px-2 py-1 text-xs font-medium text-red-800 hover:bg-red-100"
              >
                <RefreshCw className="size-3.5" aria-hidden />
                Retry
              </button>
            </Alert>
          </div>
        ) : cranes.length === 0 ? (
          <EmptyState
            title="No cranes in this period"
            description="The calendar returned no cranes for these dates. Try another period."
            action={
              <button
                type="button"
                onClick={() => setRange(today, addDays(today, 29))}
                className="btn-secondary !py-1.5 !text-[15px]"
              >
                Reset dates
              </button>
            }
          />
        ) : focusEmpty ? (
          <EmptyState
            title="No cranes match these dates and filters."
            description="Try another period, another tab or fewer filters."
            action={
              activeFilters ? (
                <button type="button" onClick={clearFilters} className="btn-secondary !py-1.5 !text-[15px]">
                  Clear filters
                </button>
              ) : undefined
            }
          />
        ) : focus === "all" ? (
          <>
            <GroupSection title="Available for the whole period" tone="whole" count={groups.whole.length} rows={groups.whole} open {...groupProps} />
            <GroupSection title="Available for part of the period" tone="part" count={groups.part.length} rows={groups.part} open {...groupProps} />
            <GroupSection
              title="Not available"
              tone="none"
              count={groups.none.length}
              rows={groups.none}
              open={showNotAvailable}
              onOpenChange={setShowNotAvailable}
              {...groupProps}
            />
          </>
        ) : (
          <GroupSection
            title={focusTabs.find((tab) => tab.value === focus)!.label}
            tone={focus}
            count={groups[focus].length}
            rows={groups[focus]}
            open
            first
            {...groupProps}
          />
        )}
      </section>
    </div>
  );
}

function LoadingRows() {
  return (
    <div className="space-y-3 p-5" role="status" aria-label="Loading crane availability">
      {[0, 1, 2, 3, 4].map((row) => (
        <div key={row} className="grid grid-cols-1 gap-2 md:grid-cols-[minmax(0,1.2fr)_minmax(220px,1.5fr)_minmax(0,1fr)] md:items-center">
          <div className="space-y-1.5">
            <Skeleton className="h-4 w-40" />
            <Skeleton className="h-3 w-32" />
          </div>
          <Skeleton className="h-2.5 w-full rounded-full" />
          <Skeleton className="h-4 w-44" />
        </div>
      ))}
    </div>
  );
}

const GROUP_DOT: Record<"whole" | "part" | "none", string> = {
  whole: "bg-emerald-500",
  part: "bg-amber-500",
  none: "bg-slate-500",
};

function GroupSection({
  title,
  tone,
  count,
  rows,
  open,
  first = false,
  onOpenChange,
  expandedId,
  view,
  onToggle,
}: {
  first?: boolean;
  title: string;
  tone: "whole" | "part" | "none";
  count: number;
  rows: ClassifiedCrane[];
  open: boolean;
  onOpenChange?: (open: boolean) => void;
  expandedId: string | null;
  view: ViewState;
  onToggle: (craneId: string) => void;
}) {
  const collapsible = Boolean(onOpenChange);
  const headerContent = (
    <>
      {collapsible ? (
        <ChevronDown
          className={cn(
            "size-3.5 shrink-0 text-slate-500 transition-transform",
            !open && "-rotate-90 motion-reduce:transition-none",
          )}
          aria-hidden
        />
      ) : (
        <span className="size-3.5 shrink-0" aria-hidden />
      )}
      <span className={cn("size-2 shrink-0 rounded-full", GROUP_DOT[tone])} aria-hidden />
      <span className="text-[13px] font-medium tracking-[0.06em] text-slate-500 uppercase 2xl:text-[14px]">{title}</span>
      <span className="text-[13px] text-slate-500 tabular-nums 2xl:text-[14px]">{count}</span>
      {!open && collapsible && count > 0 ? (
        <span className="ml-auto text-[14px] font-medium text-accent-500 2xl:text-[15px]">Show</span>
      ) : null}
    </>
  );

  return (
    <section aria-label={`${title}, ${count}`} className={cn(!first && "border-t border-ink-800")}>
      {collapsible ? (
        <button
          type="button"
          onClick={() => onOpenChange?.(!open)}
          aria-expanded={open}
          className="flex w-full items-center gap-2 bg-ink-950/40 px-4 py-2.5 text-left transition-colors hover:bg-ink-850/70 2xl:px-5"
        >
          {headerContent}
        </button>
      ) : (
        <div className="flex w-full items-center gap-2 bg-ink-950/40 px-4 py-2.5 text-left 2xl:px-5">{headerContent}</div>
      )}

      {open
        ? rows.map((row) => (
            <CraneRow
              key={row.crane.craneId}
              row={row}
              view={view}
              expanded={expandedId === row.crane.craneId}
              onToggle={onToggle}
            />
          ))
        : null}
    </section>
  );
}

function CraneRow({
  row,
  view,
  expanded,
  onToggle,
}: {
  row: ClassifiedCrane;
  view: ViewState;
  expanded: boolean;
  onToggle: (craneId: string) => void;
}) {
  const { crane, availability } = row;
  const [requestOpen, setRequestOpen] = useState(false);
  const panelId = `availability-panel-${crane.craneId}`;
  const bookings = useMemo(
    () => bookingsWithin(crane, view.from, view.to),
    [crane, view.from, view.to],
  );
  const totalDays = Math.max(1, diffDays(view.from, view.to) + 1);
  const today = todayKey();
  const todayOffset = diffDays(view.from, today);
  const showToday = todayOffset >= 0 && todayOffset < totalDays;

  // The first free run is what the request window is told about. It is not the
  // whole period on screen: a partly free crane may only be free from the 20th.
  const firstFree = availability.segments.find((segment) => segment.kind === "free");
  const freeWindow =
    availability.kind === "none"
      ? undefined
      : { from: firstFree?.start ?? view.from, to: firstFree?.end ?? view.to };

  return (
    <article
      className={cn(
        "border-t border-ink-800 transition-colors",
        expanded && "bg-ink-850/60",
      )}
    >
      <div
        role="button"
        tabIndex={0}
        aria-expanded={expanded}
        aria-controls={panelId}
        aria-label={`${crane.craneLabel}, ${formatCapacityT(crane.capacityT)}, ${craneTypeLabel(crane.craneTypeName)}. ${availability.sentence}. ${crane.vendorName}, ${crane.currentLocation}.`}
        onClick={(event) => {
          if ((event.target as HTMLElement).closest("a,button")) return;
          onToggle(crane.craneId);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            onToggle(crane.craneId);
          }
        }}
        className={cn(
          "grid cursor-pointer grid-cols-1 gap-3 px-4 py-4 outline-offset-[-3px] transition-colors hover:bg-ink-850/80 2xl:px-5 2xl:py-[18px]",
          "md:grid-cols-[minmax(0,1.05fr)_minmax(260px,1.3fr)_minmax(0,0.9fr)] md:items-center md:gap-5",
          expanded && "border-l-2 border-brand-500",
        )}
      >
        <div className="order-1 min-w-0">
          <p className="flex items-center gap-2 text-[15px] leading-tight font-semibold text-white 2xl:text-[16px]">
            <span className="grid size-5 shrink-0 place-items-center rounded-md border border-ink-800 bg-ink-900">
              <ChevronDown
                className={cn(
                  "size-3 text-slate-500 transition-transform",
                  !expanded && "-rotate-90 motion-reduce:transition-none",
                )}
                aria-hidden
              />
            </span>
            <span className="truncate">{crane.craneLabel}</span>
          </p>
          <p className="mt-1.5 truncate pl-7 text-[14px] text-slate-500 2xl:text-[15px]">
            {formatCapacityT(crane.capacityT)} · {craneTypeLabel(crane.craneTypeName)}
          </p>
          <p className="truncate pl-7 text-[14px] text-slate-500 2xl:text-[15px]">
            {crane.vendorName} · {crane.currentLocation}
          </p>
        </div>

        <div className="order-3 min-w-0 md:order-2">
          <CraneStrip
            availability={availability}
            from={view.from}
            to={view.to}
            totalDays={totalDays}
            todayPosition={showToday ? todayOffset : null}
          />
        </div>

        <div className="order-2 min-w-0 md:order-3 md:text-right">
          <p className="text-[15px] leading-snug font-medium text-slate-600 2xl:text-[16px]">
            {availability.sentence}
          </p>
          {availability.kind === "part" && availability.blocker ? (
            <p className="mt-1 text-[14px] leading-snug text-slate-500 2xl:text-[15px]">
              {availability.blocker}
            </p>
          ) : null}
        </div>
      </div>

      {expanded ? (
        <div id={panelId} className="border-t border-ink-800 bg-ink-900/30 px-4 py-4 md:pl-11 2xl:px-5 2xl:md:pl-12">
          <p className="text-[13px] font-medium tracking-[0.06em] text-slate-500 uppercase 2xl:text-[14px]">
            In this period
          </p>
          {bookings.length === 0 ? (
            <p className="mt-2 text-[15px] text-slate-500 2xl:text-[16px]">
              Available the whole period.
            </p>
          ) : (
            <ul className="mt-2 space-y-1.5">
              {bookings.map((segment) => (
                <BookingLineRow
                  key={`${segment.start}-${segment.state}-${segment.reservationId ?? "none"}`}
                  segment={segment}
                />
              ))}
            </ul>
          )}

          <div className="mt-4 flex flex-wrap items-center gap-2">
            <Link
              to="/app/cranes/$craneId"
              params={{ craneId: crane.craneId }}
              className="btn-secondary !py-1.5 !text-[15px] 2xl:!text-[16px]"
            >
              <ArrowUpRight className="size-3.5" aria-hidden />
              Open crane
            </Link>
            <button
              type="button"
              onClick={() => setRequestOpen(true)}
              className="btn-primary btn-gradient !py-1.5 !text-[15px] 2xl:!text-[16px]"
            >
              <Mail className="size-3.5" aria-hidden />
              Start an RFQ
            </button>
          </div>

          <RequestCraneDialog
            open={requestOpen}
            onOpenChange={setRequestOpen}
            freeWindow={freeWindow}
            availabilityNote={
              availability.kind === "none"
                ? availability.blocker ?? "Not available in this period"
                : undefined
            }
            crane={{
              craneId: crane.craneId,
              vendorId: crane.vendorId,
              vendorName: crane.vendorName,
              equipmentNumber: crane.serialRegistrationNo,
              typeOfCraneCode: crane.craneTypeCode,
              typeOfCraneName: crane.craneTypeName,
              capacityT: crane.capacityT,
              currentLocation: crane.currentLocation,
              stateCode: crane.stateCode,
              stateName: crane.stateName,
              availableFrom: null,
            }}
          />
        </div>
      ) : null}
    </article>
  );
}

function BookingLineRow({ segment }: { segment: DaySegment }) {
  return (
    <li className="flex items-center gap-2.5 text-[15px] text-slate-600 2xl:text-[16px]">
      <span
        className={cn("size-1.5 shrink-0 rounded-full", DAY_STATE_TONES[segment.state])}
        aria-hidden
      />
      <span className="font-mono tracking-tight tabular-nums">{bookingLine(segment)}</span>
    </li>
  );
}

function CraneStrip({
  availability,
  from,
  to,
  totalDays,
  todayPosition,
}: {
  availability: RangeAvailability;
  from: string;
  to: string;
  totalDays: number;
  todayPosition: number | null;
}) {
  const segments =
    availability.segments.length > 0
      ? availability.segments
      : [{ state: "AVAILABLE" as const, kind: "free" as const, reservationId: null, start: from, end: to, days: totalDays }];

  return (
    <div className="rounded-lg bg-ink-950/60 px-2.5 py-2 ring-1 ring-inset ring-ink-800">
      <div
        className="relative flex h-3 gap-0.5 overflow-hidden rounded-[5px] bg-ink-800"
        role="img"
        aria-label={`${availability.sentence}. From ${formatDayFull(from)} to ${formatDayFull(to)}.${todayPosition !== null ? " Today is inside this period." : ""}`}
      >
        {segments.map((segment) => (
          <span
            key={`${segment.start}-${segment.state}-${segment.reservationId ?? "none"}`}
            title={bookingLine(segment)}
            className={cn("h-full", DAY_STATE_TONES[segment.state])}
            style={{ flexGrow: segment.days, flexBasis: 0 }}
          />
        ))}
        {todayPosition !== null ? (
          <span
            className="absolute inset-y-0 z-10 w-[2px] rounded-full bg-white/90"
            style={{ left: `${((todayPosition + 0.5) / totalDays) * 100}%` }}
            aria-hidden
          />
        ) : null}
      </div>
      <div className="mt-1.5 flex items-baseline justify-between gap-2 font-mono text-[13px] tracking-tight text-slate-500 tabular-nums">
        <span>{formatDay(from)}</span>
        {todayPosition !== null ? (
          <span className="font-sans font-medium text-brand-700">Today</span>
        ) : null}
        <span>{formatDay(to)}</span>
      </div>
    </div>
  );
}

