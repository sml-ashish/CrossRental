import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, ChevronDown, RefreshCw } from "lucide-react";
import { PageBackButton } from "@/components/ui/page-back-button";
import { DateInput } from "@/components/ui/form";
import { Skeleton } from "@/components/ui/skeleton";
import { VendorPage } from "@/components/vendor/vendor-page";
import {
  addDays,
  bookingLine,
  bookingsWithin,
  classifyRange,
  daysBetween,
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
  type ClassifiedCrane,
  type DaySegment,
  type RangeAvailability,
} from "@/lib/availability";
import {
  getVendorBookingCalendar,
  type CalendarCrane,
  DAY_STATE_LABELS,
  DAY_STATE_TONES,
  DAY_STATES,
  type CalendarView,
} from "@/lib/calendar";
import { cn } from "@/lib/cn";
import { craneTypeLabel, formatCapacityT } from "@/lib/format";

/**
 * The vendor's fleet schedule, answered the same way as the sales-side
 * availability screen: pick a period, then read three groups — free the whole
 * time, free for part of it, not available. Each row carries a plain sentence
 * and a thin strip, so the answer never depends on colour alone.
 *
 * Laid out like My fleet: count tiles that double as filters, then one ruled
 * card with its toolbar, a column header and the rows.
 *
 * Read-only and vendor-scoped by the endpoint: there is no customer, site,
 * budget or other vendor in the response, and nothing here writes a booking.
 * A day reads as one of the crane statuses; SML's award makes it Booked.
 */

type GroupKey = "whole" | "part" | "none";
type GroupFilter = "all" | GroupKey;

/**
 * The calendar view lives in the URL so a range and its filters survive a
 * refresh and can be shared. Every value is validated on read.
 */
interface CalendarSearch {
  from?: string;
  to?: string;
  available?: "1";
  group?: "whole" | "part" | "none";
  type?: string;
  min?: string;
}

function parseGroupFilter(value: unknown): GroupFilter {
  return value === "whole" || value === "part" || value === "none" ? value : "all";
}

function parseRangeSearch(from: unknown, to: unknown, today: string): { from: string; to: string } {
  if (typeof from === "string" && typeof to === "string" && isDay(from) && isDay(to) && from <= to) {
    return { from, to };
  }
  return defaultRange(today);
}

const GROUP_TITLES: Record<GroupKey, string> = {
  whole: "Free for the whole period",
  part: "Free for part of the period",
  none: "Not available",
};

// The fleet list's header and row rhythm, on a three-column grid.
const ROW_GRID =
  "grid grid-cols-1 gap-2 md:grid-cols-[minmax(0,1.1fr)_minmax(240px,1.6fr)_minmax(0,1fr)] md:items-center md:gap-6";
const TH =
  "text-[13px] font-medium tracking-[0.06em] whitespace-nowrap text-slate-500 uppercase 2xl:text-[14px]";
const ROW_LINK =
  "inline-flex items-center gap-1 rounded-sm text-[14px] font-medium text-accent-400 transition-colors hover:text-accent-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-500 2xl:text-[15px]";
const CHEVRON = "shrink-0 text-slate-500 transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none";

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

/** Share of crane-days in the period that are reserved, 0–100. */
function reservedPercent(cranes: CalendarCrane[], from: string, to: string): number {
  const days = daysBetween(from, to);
  const total = cranes.length * days.length;
  if (total === 0) return 0;
  const inRange = new Set(days);
  let reserved = 0;
  for (const crane of cranes) {
    for (const day of crane.days) {
      if (day.state === "RESERVED" && inRange.has(day.date)) reserved += 1;
    }
  }
  return Math.round((reserved / total) * 100);
}

export function VendorBookingCalendarPage() {
  const today = todayKey();
  const navigate = useNavigate();
  const routeSearch = useSearch({ strict: false }) as CalendarSearch;
  const [range, setRange] = useState(() => parseRangeSearch(routeSearch.from, routeSearch.to, today));
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [showNotAvailable, setShowNotAvailable] = useState(() => routeSearch.available === "1");
  const [groupFilter, setGroupFilter] = useState<GroupFilter>(() => parseGroupFilter(routeSearch.group));
  const [typeCode, setTypeCode] = useState(() =>
    typeof routeSearch.type === "string" ? routeSearch.type : "",
  );
  const [minCapacity, setMinCapacity] = useState(() =>
    typeof routeSearch.min === "string" ? routeSearch.min : "",
  );
  // Explains any automatic correction (a negative capacity, a reversed period)
  // instead of applying it silently.
  const [notice, setNotice] = useState<string | null>(null);

  // Shareable view: the range and filters live in the URL (replace, so changing
  // them does not fill the back stack). Invalid parameters are dropped here.
  useEffect(() => {
    void navigate({
      to: "/app/calendar",
      replace: true,
      search: {
        from: range.from,
        to: range.to,
        ...(showNotAvailable ? { available: "1" as const } : {}),
        ...(groupFilter !== "all" ? { group: groupFilter } : {}),
        ...(typeCode ? { type: typeCode } : {}),
        ...(minCapacity ? { min: minCapacity } : {}),
      },
    });
  }, [range, showNotAvailable, groupFilter, typeCode, minCapacity, navigate]);

  const chunks = useMemo(() => splitRange(range.from, range.to), [range.from, range.to]);
  const calendar = useQuery({
    queryKey: ["vendor-booking-calendar", range.from, range.to],
    queryFn: async () => {
      const parts: CalendarView[] = [];
      for (const chunk of chunks) {
        const response = await getVendorBookingCalendar(chunk);
        parts.push(response.calendar);
      }
      return mergeCalendars(parts);
    },
  });

  const cranes = useMemo(() => calendar.data?.cranes ?? [], [calendar.data]);
  const types = useMemo(() => {
    const map = new Map<string, string>();
    for (const crane of cranes) map.set(crane.craneTypeCode, crane.craneTypeName);
    return [...map.entries()]
      .map(([value, label]) => ({ value, label }))
      .sort((left, right) => left.label.localeCompare(right.label));
  }, [cranes]);
  const classified = useMemo(
    () =>
      cranes
        .filter((crane) =>
          matchesFilters(crane, { type: typeCode, min: minCapacity, state: "", q: "" }),
        )
        .map((crane) => ({ crane, availability: classifyRange(crane, range.from, range.to) })),
    [cranes, range.from, range.to, typeCode, minCapacity],
  );
  const groups = useMemo(() => groupByAvailability(classified), [classified]);
  const percent = useMemo(
    () => reservedPercent(cranes, range.from, range.to),
    [cranes, range.from, range.to],
  );

  const presets = useMemo(() => presetsFor(today), [today]);
  const hasFilters = typeCode !== "" || minCapacity !== "" || groupFilter !== "all";

  const collapse = () => setExpandedId(null);
  const toggleRow = (craneId: string) =>
    setExpandedId((current) => (current === craneId ? null : craneId));

  const clearFilters = () => {
    setTypeCode("");
    setMinCapacity("");
    setGroupFilter("all");
    setNotice(null);
    collapse();
  };

  const changeFrom = (value: string) => {
    if (!isDay(value)) return;
    if (value > range.to) {
      // The period would invert; push To out by the same length and say so.
      const nextTo = addDays(value, Math.max(0, diffDays(range.from, range.to)));
      setRange({ from: value, to: nextTo });
      setNotice(`From can't be after To — To was moved to ${formatDay(nextTo)} to keep the period valid.`);
    } else {
      setRange({ from: value, to: range.to });
      setNotice(null);
    }
    collapse();
  };

  const changeTo = (value: string) => {
    if (!isDay(value)) return;
    if (value < range.from) {
      // The period would invert; pull From back and say so.
      setRange({ from: value, to: value });
      setNotice(`To can't be before From — From was moved to ${formatDay(value)} to keep the period valid.`);
    } else {
      setRange({ from: range.from, to: value });
      setNotice(null);
    }
    collapse();
  };

  // Each count is also the filter for it, as on My fleet.
  const tiles: Array<{ key: GroupFilter; label: string; count: number }> = [
    { key: "all", label: "All cranes", count: classified.length },
    { key: "whole", label: "Free whole period", count: groups.whole.length },
    { key: "part", label: "Partly free", count: groups.part.length },
    { key: "none", label: "Not available", count: groups.none.length },
  ];

  const visibleGroups = (["whole", "part", "none"] as const).filter(
    (key) => groupFilter === "all" || groupFilter === key,
  );

  return (
    <VendorPage>
      <div className="mb-4 flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          <PageBackButton className="mb-1 text-slate-500 hover:text-white" />
          <h1 className="enq-serif text-[28px] leading-tight font-medium tracking-tight text-white 2xl:text-[32px]">
            Crane schedule
          </h1>
          <p className="mt-1 max-w-3xl text-[15px] text-slate-500">
            When each of your cranes is on hire, booked or unavailable. SML books a crane when a
            quotation is awarded, so this view is read-only.
          </p>
        </div>
        <Link to="/app/fleet" className={ROW_LINK}>
          My fleet
          <ArrowRight className="size-3.5" aria-hidden />
        </Link>
      </div>

      <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
        {tiles.map((tile) => (
          <button
            key={tile.key}
            type="button"
            aria-pressed={groupFilter === tile.key}
            onClick={() => {
              setGroupFilter(tile.key);
              if (tile.key === "none") setShowNotAvailable(true);
              collapse();
            }}
            className={cn(
              "enq-card flex flex-col items-start gap-1 px-3.5 py-3 text-left transition-[border-color,scale] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.98]",
              groupFilter === tile.key && "!border-accent-500/60",
            )}
          >
            <span className="text-[13px] text-slate-500">{tile.label}</span>
            <span className="text-[22px] leading-none font-semibold text-white tabular-nums">
              {calendar.isPending ? "–" : tile.count}
            </span>
          </button>
        ))}
      </div>

      <section className="enq-card overflow-hidden" aria-label="Your cranes by availability">
        {/* Toolbar: the period first, then the narrowing filters. */}
        <div className="flex flex-wrap items-center gap-2 border-b border-ink-800 px-4 py-3">
          <div className="flex items-center gap-1.5">
            <DateInput
              id="vendor-calendar-from"
              value={range.from}
              onChange={changeFrom}
              ariaLabel="From"
              className="h-9 w-auto py-0 text-[14px]"
            />
            <span className="text-[14px] text-slate-500">to</span>
            <DateInput
              id="vendor-calendar-to"
              value={range.to}
              onChange={changeTo}
              ariaLabel="To"
              className="h-9 w-auto py-0 text-[14px]"
            />
          </div>
          <div
            className="flex items-center gap-0.5 rounded-lg border border-ink-800 bg-ink-950 p-0.5"
            role="group"
            aria-label="Quick date ranges"
          >
            {presets.map((preset) => {
              const selected = range.from === preset.from && range.to === preset.to;
              return (
                <button
                  key={preset.key}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => {
                    setRange({ from: preset.from, to: preset.to });
                    setNotice(null);
                    collapse();
                  }}
                  className={cn(
                    "rounded-md px-2.5 py-1 text-[14px] whitespace-nowrap transition-colors duration-150",
                    selected
                      ? "bg-ink-900 font-medium text-white shadow-[0_1px_2px_rgba(16,24,40,0.08)] ring-1 ring-ink-800"
                      : "text-slate-600 hover:text-white",
                  )}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>
          <select
            value={typeCode}
            onChange={(event) => {
              setTypeCode(event.target.value);
              collapse();
            }}
            aria-label="Crane type"
            className="field-input h-9 w-auto py-0 text-[14px]"
          >
            <option value="">All crane types</option>
            {types.map((type) => (
              <option key={type.value} value={type.value}>
                {type.label}
              </option>
            ))}
          </select>
          <input
            type="number"
            inputMode="numeric"
            value={minCapacity}
            onChange={(event) => {
              const raw = event.target.value;
              const cleaned = raw.replace(/[^0-9]/g, "");
              setMinCapacity(cleaned);
              if (raw !== cleaned) {
                setNotice(
                  raw.includes("-")
                    ? cleaned
                      ? `Capacity can't be negative — showing ${cleaned} T instead.`
                      : "Capacity can't be negative — the filter was cleared."
                    : "Only digits are allowed in the minimum capacity filter.",
                );
              } else {
                setNotice(null);
              }
              collapse();
            }}
            placeholder="Min. capacity (T)"
            aria-label="Minimum capacity in T"
            className="field-input h-9 w-40 py-0 text-[14px]"
          />
          {hasFilters ? (
            <button
              type="button"
              onClick={clearFilters}
              className="rounded-md px-2 py-1 text-[14px] font-medium text-accent-400 transition-colors hover:text-white"
            >
              Clear filters
            </button>
          ) : null}
          {!calendar.isPending && !calendar.isError && cranes.length > 0 ? (
            <p className="ml-auto text-[14px] text-slate-500 tabular-nums" aria-live="polite">
              Booked <span className="font-semibold text-white">{percent}%</span> of this period
            </p>
          ) : null}
        </div>

        {notice ? (
          <p
            role="status"
            className="border-b border-ink-800 bg-ink-900/50 px-4 py-2 text-[13px] text-amber-400"
          >
            {notice}
          </p>
        ) : null}

        {calendar.isPending ? (
          <LoadingRows />
        ) : calendar.isError ? (
          <div className="mx-auto max-w-md px-6 py-16 text-center">
            <p className="text-[15px] text-slate-700">
              The schedule could not be read for these dates. Nothing has changed; try again.
            </p>
            <button
              type="button"
              onClick={() => void calendar.refetch()}
              className="btn-secondary mt-4 !py-1.5 !text-[14px]"
            >
              <RefreshCw className="size-3.5" aria-hidden /> Retry
            </button>
          </div>
        ) : cranes.length === 0 ? (
          <div className="mx-auto max-w-sm px-6 py-16 text-center">
            <p className="text-[15px] text-slate-700">You haven't added any cranes yet.</p>
            <Link to="/app/fleet" className={cn(ROW_LINK, "mt-3")}>
              Go to My fleet
            </Link>
          </div>
        ) : classified.length === 0 ? (
          <div className="mx-auto max-w-sm px-6 py-16 text-center">
            <p className="text-[15px] text-slate-700">No cranes match these filters.</p>
            <button type="button" onClick={clearFilters} className={cn(ROW_LINK, "mt-3")}>
              Clear filters
            </button>
          </div>
        ) : (
          <>
            <div className={cn(ROW_GRID, "hidden bg-ink-950 px-5 py-2.5 md:grid")}>
              <span className={cn(TH, "pl-6")}>Crane</span>
              <span className={TH}>
                {formatDay(range.from)} – {formatDay(range.to)}
              </span>
              <span className={TH}>Availability</span>
            </div>
            {visibleGroups.map((key) => (
              <GroupSection
                key={key}
                title={GROUP_TITLES[key]}
                rows={groups[key]}
                open={key !== "none" || showNotAvailable || groupFilter === "none"}
                onOpenChange={key === "none" && groupFilter !== "none" ? setShowNotAvailable : undefined}
                from={range.from}
                to={range.to}
                expandedId={expandedId}
                onToggle={toggleRow}
              />
            ))}
            <Legend />
          </>
        )}
      </section>
    </VendorPage>
  );
}

function Legend() {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-ink-800 px-5 py-3 text-[13px] text-slate-500 2xl:text-[14px]">
      {DAY_STATES.map((state) => (
        <span key={state} className="inline-flex items-center gap-1.5">
          <span className={cn("size-2 rounded-full", DAY_STATE_TONES[state])} aria-hidden />
          {DAY_STATE_LABELS[state]}
        </span>
      ))}
      <span className="inline-flex items-center gap-1.5">
        <span className="h-3 w-px bg-accent-500" aria-hidden />
        Today
      </span>
    </div>
  );
}

function LoadingRows() {
  return (
    <div className="divide-y divide-ink-800" role="status" aria-label="Loading your schedule">
      {[0, 1, 2, 3, 4].map((row) => (
        <div key={row} className={cn(ROW_GRID, "px-5 py-4")}>
          <div className="space-y-1.5 md:pl-6">
            <Skeleton className="h-4 w-40" />
            <Skeleton className="h-3 w-28" />
          </div>
          <Skeleton className="h-2.5 w-full rounded-full" />
          <Skeleton className="h-4 w-44" />
        </div>
      ))}
    </div>
  );
}

function GroupSection({
  title,
  rows,
  open,
  onOpenChange,
  from,
  to,
  expandedId,
  onToggle,
}: {
  title: string;
  rows: ClassifiedCrane[];
  open: boolean;
  onOpenChange?: (open: boolean) => void;
  from: string;
  to: string;
  expandedId: string | null;
  onToggle: (craneId: string) => void;
}) {
  const label = (
    <>
      <span className="enq-label">{title}</span>
      <span className="text-[13px] text-slate-500 tabular-nums 2xl:text-[14px]">{rows.length}</span>
    </>
  );

  return (
    <section aria-label={`${title}, ${rows.length}`} className="border-t border-ink-800">
      {onOpenChange ? (
        <button
          type="button"
          onClick={() => onOpenChange(!open)}
          aria-expanded={open}
          className="flex w-full items-center gap-2 bg-ink-950/60 px-5 py-2 text-left transition-colors hover:bg-ink-850"
        >
          <ChevronDown className={cn(CHEVRON, "size-4", !open && "-rotate-90")} aria-hidden />
          {label}
          {!open && rows.length > 0 ? (
            <span className="ml-auto text-[13px] font-medium text-accent-400">Show</span>
          ) : null}
        </button>
      ) : (
        <div className="flex items-center gap-2 bg-ink-950/60 px-5 py-2 pl-11">{label}</div>
      )}

      {open && rows.length === 0 ? (
        <p className="border-t border-ink-800 px-5 py-4 pl-11 text-[14px] text-slate-500">None in this period.</p>
      ) : null}
      {open
        ? rows.map((row) => (
            <CraneRow
              key={row.crane.craneId}
              row={row}
              from={from}
              to={to}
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
  from,
  to,
  expanded,
  onToggle,
}: {
  row: ClassifiedCrane;
  from: string;
  to: string;
  expanded: boolean;
  onToggle: (craneId: string) => void;
}) {
  const { crane, availability } = row;
  const panelId = `vendor-availability-panel-${crane.craneId}`;
  const bookings = useMemo(() => bookingsWithin(crane, from, to), [crane, from, to]);
  const totalDays = Math.max(1, diffDays(from, to) + 1);
  const todayOffset = diffDays(from, todayKey());
  const showToday = todayOffset >= 0 && todayOffset < totalDays;

  return (
    <article className="border-t border-ink-800">
      <div
        role="button"
        tabIndex={0}
        aria-expanded={expanded}
        aria-controls={panelId}
        aria-label={`${crane.craneLabel}, ${formatCapacityT(crane.capacityT)}, ${craneTypeLabel(crane.craneTypeName)}. ${availability.sentence}.`}
        data-selected={expanded}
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
        className={cn(ROW_GRID, "fiori-row cursor-pointer px-5 py-4 2xl:py-[18px]")}
      >
        <div className="flex min-w-0 items-start gap-2">
          <ChevronDown
            className={cn(CHEVRON, "mt-1 size-4", !expanded && "-rotate-90")}
            aria-hidden
          />
          <div className="min-w-0">
            <p className="truncate text-[15px] font-semibold text-white 2xl:text-[16px]">{crane.craneLabel}</p>
            <p className="truncate text-[14px] text-slate-500 tabular-nums 2xl:text-[15px]">
              {formatCapacityT(crane.capacityT)} · {craneTypeLabel(crane.craneTypeName)}
            </p>
          </div>
        </div>

        <div className="order-3 min-w-0 md:order-none">
          <CraneStrip
            availability={availability}
            from={from}
            to={to}
            totalDays={totalDays}
            todayPosition={showToday ? todayOffset : null}
          />
        </div>

        <div className="min-w-0 pl-6 md:pl-0">
          <p className="text-[15px] text-slate-700 2xl:text-[16px]">{availability.sentence}</p>
          {availability.kind === "part" && availability.blocker ? (
            <p className="text-[13px] text-slate-500 2xl:text-[14px]">{availability.blocker}</p>
          ) : null}
        </div>
      </div>

      {expanded ? (
        <div id={panelId} className="border-t border-ink-800 bg-ink-950/40 px-5 py-4 pl-11">
          <p className="enq-label">In this period</p>
          {bookings.length === 0 ? (
            <p className="mt-1.5 text-[15px] text-slate-500">Available the whole period.</p>
          ) : (
            <ul className="mt-2 space-y-1">
              {bookings.map((segment) => (
                <BookingLineRow
                  key={`${segment.start}-${segment.state}-${segment.reservationId ?? "none"}`}
                  segment={segment}
                />
              ))}
            </ul>
          )}
          <Link
            to="/app/fleet/$craneId"
            params={{ craneId: crane.craneId }}
            className={cn(ROW_LINK, "mt-3")}
          >
            Open crane
            <ArrowRight className="size-3.5" aria-hidden />
          </Link>
        </div>
      ) : null}
    </article>
  );
}

function BookingLineRow({ segment }: { segment: DaySegment }) {
  return (
    <li className="flex items-center gap-2 text-[15px] text-slate-700">
      <span className={cn("size-2 shrink-0 rounded-full", DAY_STATE_TONES[segment.state])} aria-hidden />
      <span>{bookingLine(segment)}</span>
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
      : [
          {
            state: "AVAILABLE" as const,
            kind: "free" as const,
            reservationId: null,
            start: from,
            end: to,
            days: totalDays,
          },
        ];

  return (
    <div
      className="relative flex h-2.5 gap-px overflow-hidden rounded-full bg-ink-800"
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
          className="absolute inset-y-0 z-10 w-0.5 bg-accent-500"
          style={{ left: `${((todayPosition + 0.5) / totalDays) * 100}%` }}
          aria-hidden
        />
      ) : null}
    </div>
  );
}
