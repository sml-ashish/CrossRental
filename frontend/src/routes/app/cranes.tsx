import { useMemo, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Search } from "lucide-react";
import { getFleetOverview, type FleetCrane } from "@/lib/fleetOverview";
import {
  CRANE_STATUS_VALUES,
  craneStatusCompactLabel,
  craneStatusDot,
  craneStatusLabel,
  type CraneStatus,
} from "@/lib/craneStatus";
import { craneMakeModel, craneTypeLabel, formatCapacityT, lastConfirmedDateAge } from "@/lib/format";
import { formatInr } from "@/lib/quotations";
import { cn } from "@/lib/cn";
import { useTheme } from "@/lib/theme";
import { enquiryPageClass } from "@/lib/enquiryLayout";
import { Alert } from "@/components/ui/alert";
import { PageBackButton } from "@/components/ui/page-back-button";
import { Spinner } from "@/components/ui/spinner";
import { CraneCode } from "@/components/ui/crane-code";

/**
 * Fleet (SML): every approved vendor's crane on one ruled list.
 *
 * The repository view — what each crane is, whose it is, where it is, how fresh
 * that is — plus the two numbers that make it a decision list: how many live
 * quotations a crane carries (and the best total among them) and how many
 * enquiries it has already served. A crane opens its detail, where the quotes
 * are compared and awarded.
 *
 * The whole fleet is fetched once and filtered here, so typing and clicking a
 * count respond instantly.
 */

type Quick = "all" | CraneStatus | "quoted" | "stale";
type SortKey = "crane" | "vendor" | "capacity" | "status" | "quotes" | "jobs" | "updated";

const TH =
  "px-3 py-2.5 text-left text-[13px] font-medium tracking-[0.06em] whitespace-nowrap text-slate-500 uppercase 2xl:text-[14px]";
const TD = "overflow-hidden px-3 py-3.5 align-middle leading-6 text-ellipsis whitespace-nowrap";

function compare(a: FleetCrane, b: FleetCrane, key: SortKey): number {
  switch (key) {
    case "crane":
      return a.serialRegistrationNo.localeCompare(b.serialRegistrationNo);
    case "vendor":
      return (a.vendorName ?? "").localeCompare(b.vendorName ?? "");
    case "capacity":
      return a.capacityT - b.capacityT;
    case "status":
      return CRANE_STATUS_VALUES.indexOf(a.currentStatus) - CRANE_STATUS_VALUES.indexOf(b.currentStatus);
    case "quotes":
      return a.stats.liveQuotes - b.stats.liveQuotes;
    case "jobs":
      return a.stats.fulfilled - b.stats.fulfilled;
    case "updated":
      return a.freshness.daysSinceUpdate - b.freshness.daysSinceUpdate;
  }
}

export function CranesPage() {
  const { theme } = useTheme();
  const navigate = useNavigate();
  const overview = useQuery({ queryKey: ["fleet-overview"], queryFn: getFleetOverview });

  const [quick, setQuick] = useState<Quick>("all");
  const [search, setSearch] = useState("");
  const [type, setType] = useState("");
  const [sort, setSort] = useState<{ key: SortKey; dir: "asc" | "desc" }>({
    key: "quotes",
    dir: "desc",
  });

  const cranes = useMemo(() => overview.data?.cranes ?? [], [overview.data]);

  const counts = useMemo(() => {
    const byStatus = new Map<string, number>();
    for (const crane of cranes) {
      byStatus.set(crane.currentStatus, (byStatus.get(crane.currentStatus) ?? 0) + 1);
    }
    return {
      all: cranes.length,
      byStatus,
      // Tagged on an open RFQ, quoted or not — the commitment, not the quotes.
      onOpenRfq: cranes.filter((crane) => crane.stats.onOpenRfq).length,
      stale: cranes.filter((crane) => crane.freshness.stale).length,
    };
  }, [cranes]);

  const types = useMemo(() => {
    const names = new Map<string, string>();
    for (const crane of cranes) {
      names.set(crane.typeOfCraneCode, craneTypeLabel(crane.typeOfCrane?.name ?? crane.typeOfCraneCode));
    }
    return [...names.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [cranes]);

  const rows = useMemo(() => {
    const needle = search.trim().toLowerCase();
    const filtered = cranes.filter((crane) => {
      if (quick === "quoted" && !crane.stats.onOpenRfq) return false;
      if (quick === "stale" && !crane.freshness.stale) return false;
      if (quick !== "all" && quick !== "quoted" && quick !== "stale" && crane.currentStatus !== quick) {
        return false;
      }
      if (type && crane.typeOfCraneCode !== type) return false;
      if (!needle) return true;
      return [
        crane.craneCode,
        crane.serialRegistrationNo,
        crane.vendorName,
        crane.make,
        crane.model,
        crane.currentLocation,
        crane.state?.name,
        craneTypeLabel(crane.typeOfCrane?.name ?? crane.typeOfCraneCode),
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
        .includes(needle);
    });
    const sign = sort.dir === "asc" ? 1 : -1;
    return filtered.sort(
      (a, b) => sign * compare(a, b, sort.key) || a.serialRegistrationNo.localeCompare(b.serialRegistrationNo),
    );
  }, [cranes, quick, type, search, sort]);

  const onSort = (key: SortKey) =>
    setSort((prev) =>
      prev.key === key ? { key, dir: prev.dir === "asc" ? "desc" : "asc" } : { key, dir: "desc" },
    );

  const tiles: Array<{ value: Quick; label: string; count: number; dot?: string }> = [
    { value: "all", label: "All cranes", count: counts.all },
    ...CRANE_STATUS_VALUES.map((status) => ({
      value: status as Quick,
      label: craneStatusCompactLabel(status),
      count: counts.byStatus.get(status) ?? 0,
      dot: craneStatusDot(status),
    })),
    { value: "quoted", label: "On open RFQs", count: counts.onOpenRfq },
    {
      value: "stale",
      label: `Not confirmed in ${overview.data?.staleAfterDays ?? 30} days`,
      count: counts.stale,
    },
  ];

  return (
    <div className={enquiryPageClass(theme, "font-[450]")}>
      <div className="mb-4 flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          <PageBackButton className="mb-1 text-slate-500 hover:text-white" />
          <h1 className="enq-serif text-[28px] leading-tight font-medium tracking-tight text-white 2xl:text-[32px]">
            All cranes
          </h1>
          <p className="mt-1 text-[15px] text-slate-500">
            Every approved vendor's crane, its live quotations and the work it has done.
          </p>
        </div>
      </div>

      {/* One-shot view: each count is also the filter for it. */}
      <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-5 2xl:grid-cols-10">
        {tiles.map((tile) => (
          <button
            key={tile.value}
            type="button"
            onClick={() => setQuick(tile.value)}
            aria-pressed={quick === tile.value}
            className={cn(
              "enq-card flex flex-col items-start gap-1 px-3.5 py-3 text-left transition-[border-color,scale] duration-150 active:scale-[0.98]",
              quick === tile.value && "!border-accent-500/60",
            )}
          >
            <span className="flex items-center gap-1.5 text-[13px] whitespace-nowrap text-slate-500">
              {tile.dot ? <span className={cn("size-2 rounded-full", tile.dot)} aria-hidden /> : null}
              {tile.label}
            </span>
            <span className="text-[22px] leading-none font-semibold text-white tabular-nums">
              {overview.isPending ? "–" : tile.count}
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
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Serial, vendor, make, model or place"
              aria-label="Search the fleet"
              className="field-input h-9 w-72 py-0 pr-3 pl-8 text-[14px]"
            />
          </div>
          <select
            value={type}
            onChange={(event) => setType(event.target.value)}
            aria-label="Crane type"
            className="field-input h-9 w-auto py-0 text-[14px]"
          >
            <option value="">All crane types</option>
            {types.map(([code, name]) => (
              <option key={code} value={code}>
                {name}
              </option>
            ))}
          </select>
          <p className="ml-auto text-[14px] text-slate-500 tabular-nums" aria-live="polite">
            {rows.length} of {cranes.length} cranes
          </p>
        </div>

        {overview.isPending ? (
          <div className="grid min-h-[240px] place-items-center">
            <Spinner />
          </div>
        ) : overview.isError ? (
          <div className="p-4">
            <Alert tone="error">Could not load the fleet.</Alert>
          </div>
        ) : cranes.length === 0 ? (
          <p className="px-5 py-16 text-center text-[15px] text-slate-500">
            No cranes yet. Cranes appear here once approved vendors add them to their fleet.
          </p>
        ) : rows.length === 0 ? (
          <p className="px-5 py-16 text-center text-[15px] text-slate-500">
            No cranes match. Clear the search or pick another count above.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[1080px] table-fixed border-separate border-spacing-0 text-[15px]">
              <colgroup>
                <col className="w-[19%]" />
                <col className="w-[15%]" />
                <col className="w-[13%]" />
                <col className="w-[11%]" />
                <col className="w-[14%]" />
                <col className="w-[12%]" />
                <col className="w-[7%]" />
                <col className="w-[9%]" />
              </colgroup>
              <thead>
                <tr className="bg-ink-950">
                  <SortHead label="Crane" k="crane" sort={sort} onSort={onSort} />
                  <SortHead label="Vendor" k="vendor" sort={sort} onSort={onSort} />
                  <SortHead label="Type · capacity" k="capacity" sort={sort} onSort={onSort} />
                  <SortHead label="Status" k="status" sort={sort} onSort={onSort} />
                  <th scope="col" className={TH}>
                    Location
                  </th>
                  <SortHead label="Live quotes" k="quotes" sort={sort} onSort={onSort} />
                  <SortHead label="Jobs" k="jobs" sort={sort} onSort={onSort} />
                  <SortHead label="Last confirmed" k="updated" sort={sort} onSort={onSort} />
                </tr>
              </thead>
              <tbody className="[&>tr>td]:border-b [&>tr>td]:border-ink-800">
                {rows.map((crane) => (
                  <tr
                    key={crane.id}
                    tabIndex={0}
                    onClick={() => void navigate({ to: "/app/cranes/$craneId", params: { craneId: crane.id } })}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        void navigate({ to: "/app/cranes/$craneId", params: { craneId: crane.id } });
                      }
                    }}
                    className="fiori-row cursor-pointer"
                  >
                    <td className={TD}>
                      <Link
                        to="/app/cranes/$craneId"
                        params={{ craneId: crane.id }}
                        onClick={(event) => event.stopPropagation()}
                        className="block truncate font-semibold text-white hover:underline"
                      >
                        <CraneCode code={crane.craneCode} />{crane.serialRegistrationNo}
                      </Link>
                      <span className="block truncate text-[14px] text-slate-500">
                        {craneMakeModel(crane.make, crane.model)} · {crane.yom}
                      </span>
                      {crane.modelReviewNote ? (
                        <span
                          className="block truncate text-[13px] font-medium text-amber-600"
                          title={crane.modelReviewNote}
                        >
                          {crane.modelReviewNote}
                        </span>
                      ) : null}
                    </td>
                    <td className={cn(TD, "text-slate-700")} title={crane.vendorName ?? undefined}>
                      {crane.vendorName ?? "—"}
                    </td>
                    <td className={TD}>
                      <span className="block truncate text-slate-700">
                        {craneTypeLabel(crane.typeOfCrane?.name ?? crane.typeOfCraneCode)}
                      </span>
                      <span className="block text-[14px] font-semibold text-white tabular-nums">
                        {formatCapacityT(crane.capacityT)}
                      </span>
                    </td>
                    <td className={TD}>
                      <span className="inline-flex items-center gap-1.5 text-slate-700">
                        <span
                          className={cn("size-2 shrink-0 rounded-full", craneStatusDot(crane.currentStatus))}
                          aria-hidden
                        />
                        {craneStatusLabel(crane.currentStatus)}
                      </span>
                    </td>
                    <td
                      className={cn(TD, "text-slate-700")}
                      title={`${crane.currentLocation}${crane.state ? `, ${crane.state.name}` : ""}`}
                    >
                      {crane.currentLocation}
                      {crane.state ? <span className="text-slate-500">, {crane.state.name}</span> : null}
                    </td>
                    <td className={TD}>
                      {crane.stats.liveQuotes > 0 ? (
                        <>
                          <span className="inline-flex items-center rounded-md bg-accent-500/10 px-2 py-0.5 text-[14px] font-semibold text-accent-400 tabular-nums">
                            {crane.stats.liveQuotes} live
                          </span>
                          <span className="block text-[13px] text-slate-500 tabular-nums">
                            best {formatInr(crane.stats.lowestLiveTotal, 0)}
                          </span>
                        </>
                      ) : (
                        <span className="text-slate-500">—</span>
                      )}
                    </td>
                    <td className={cn(TD, "text-slate-700 tabular-nums")}>
                      {crane.stats.fulfilled || <span className="text-slate-500">—</span>}
                    </td>
                    <td
                      className={cn(
                        TD,
                        "tabular-nums",
                        crane.freshness.stale ? "font-medium text-amber-700" : "text-slate-600",
                      )}
                      title={crane.freshness.stale ? "Not confirmed recently" : undefined}
                    >
                      {lastConfirmedDateAge(crane.statusUpdatedAt, crane.freshness.daysSinceUpdate)}
                      {crane.freshness.stale ? " · stale" : ""}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

function SortHead({
  label,
  k,
  sort,
  onSort,
}: {
  label: string;
  k: SortKey;
  sort: { key: SortKey; dir: "asc" | "desc" };
  onSort: (key: SortKey) => void;
}) {
  const active = sort.key === k;
  const Icon = sort.dir === "asc" ? ArrowUp : ArrowDown;
  return (
    <th
      scope="col"
      aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}
      className="p-0"
    >
      <button
        type="button"
        onClick={() => onSort(k)}
        className={cn(
          TH,
          "inline-flex w-full items-center gap-1 transition-colors hover:text-white",
          active && "text-white",
        )}
      >
        {label}
        {active ? <Icon className="size-3" aria-hidden /> : null}
      </button>
    </th>
  );
}
