import { useId, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  Check,
  Clock,
  Mail,
  RefreshCw,
  SlidersHorizontal,
  X,
} from "lucide-react";
import {
  lineRecommendations,
  cranesLocatedIn,
  orderedRecommendationCranes,
  refreshLineRecommendations,
  type LineRecommendations,
  type LineRecommendationsResponse,
  type RecommendationCrane,
  type RecommendationMode,
  type DistanceSort,
  DISTANCE_SORT_OPTIONS,
  RECOMMENDATION_COPY,
  RECOMMENDED_PAGE_SIZE,
  filterRecommended,
  listDistanceLabel,
  updatedLabel,
} from "@/lib/discovery";
import { getLineRfqCoverage, type LineCraneRfqState, type RaisableLine } from "@/lib/enquiries";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import {
  capacityText,
  durationText,
  lineReference,
  startText,
} from "@/components/discovery/line-panel";
import type { RouteSummary } from "@/components/discovery/route-card";
import { MULTI_COLOURS } from "@/components/google-crane-map";
import { SendRfqDialog } from "@/components/discovery/send-rfq-dialog";
import { cn } from "@/lib/cn";
import { visibleCandidateNotice } from "@/lib/notices";
import { CraneCode, craneCodeText } from "@/components/ui/crane-code";

/**
 * Panel 2: the cranes recommended for one enquiry line.
 *
 * The server owns both lists. `technical` is the stored snapshot the recommendation
 * engine produced — the list sales actually acted on — and `distance` recomputes
 * the same best-fit set live. Both answer "which cranes fit this line"; only the
 * sort chip decides whether capacity or distance leads the rows.
 *
 * Ride-option cards because the person is comparing journeys: the route distance
 * and drive time are the largest thing on the row, and every number arrives from
 * the server. The card never measures, sorts or estimates locally.
 */

export function useLineRecommendations(lineId: string | null, mode: RecommendationMode) {
  return useQuery({
    queryKey: ["enquiries", "recommendations", lineId, mode, "v2"],
    queryFn: () => lineRecommendations(lineId as string, mode),
    enabled: Boolean(lineId),
    staleTime: 30_000,
    // Keep the previous tab's rows on screen while the other list loads, so the
    // panel does not collapse to skeletons when someone compares the two views.
    placeholderData: (previous) => previous,
  });
}

function evaluatedLabel(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "Evaluated just now";
  return `Evaluated ${date.toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  })}`;
}

function listMethodLabel(crane: RecommendationCrane): string {
  return crane.distanceApproximate || crane.distanceMethod !== "road" ? "approx." : "road";
}

export interface RecommendationPanelProps {
  lineId: string;
  line: RaisableLine | null;
  mode: RecommendationMode;
  /** Order of the one best-fit list: capacity fit, or distance either way. */
  distanceSort: DistanceSort;
  onDistanceSortChange: (sort: DistanceSort) => void;
  recommendations: LineRecommendations | undefined;
  isPending: boolean;
  isError: boolean;
  error: Error | null;
  /** The selected crane's route contact, once the API answers. */
  route: RouteSummary | null;
  selectedCraneId: string | null;
  /** "From": only cranes located here are listed. */
  fromText: string;
  searchText: string;
  onSearchChange: (value: string) => void;
  onFromChange: (value: string) => void;
  onSelect: (craneId: string) => void;
  /** Cranes ticked for an RFQ. The RFQ goes to their vendors only. */
  checkedIds: ReadonlySet<string>;
  onToggleChecked: (craneId: string) => void;
  onSetChecked: (craneIds: string[]) => void;
  onModeChange: (mode: RecommendationMode) => void;
  onClear: () => void;
  onRetry: () => void;
  /**
   * The line title, facts and sort control. Off when the screen already shows
   * the line in its enquiry picker and the sort in its filter row.
   */
  showHeader?: boolean;
}

export function RecommendationPanel({
  lineId,
  line,
  mode,
  distanceSort,
  onDistanceSortChange,
  recommendations,
  isPending,
  isError,
  error,
  route,
  selectedCraneId,
  fromText,
  searchText,
  onSearchChange,
  onFromChange,
  onSelect,
  checkedIds,
  onToggleChecked,
  onSetChecked,
  onModeChange,
  onClear,
  onRetry,
  showHeader = true,
}: RecommendationPanelProps) {
  const noticeId = useId();
  const notice = visibleCandidateNotice(recommendations?.notice);
  const [sendOpen, setSendOpen] = useState(false);
  // The line's one live RFQ, if any: the footer then adds to it, and each card
  // already asked on it says so.
  const coverageQuery = useQuery({
    queryKey: ["enquiries", "line-rfq-coverage", lineId],
    queryFn: () => getLineRfqCoverage(lineId),
  });
  const coverage = coverageQuery.data?.coverage ?? null;
  const lineRfq = coverage?.rfq ?? null;
  /** Sourcing is over once the line's RFQ is awarded: nothing more can be asked on it. */
  const awarded = lineRfq?.status === "AWARDED";
  const askedState = new Map(coverage?.cranes.map((row) => [row.craneId, row.state]) ?? []);
  /** How many of `list` are not on the line's RFQ yet, for the footer's copy. */
  const newOnRfq = (list: RecommendationCrane[]) =>
    list.filter((crane) => !askedState.has(crane.craneId)).length;
  /** Who the dialog emails: the ticked cranes' vendors, or every recommended vendor. */
  const [sendScope, setSendScope] = useState<"ticked" | "recommended">("ticked");
  /** How many of the ranked cranes are revealed; the list opens on the best ten. */
  const [shown, setShown] = useState(RECOMMENDED_PAGE_SIZE);
  const sortCopy = RECOMMENDATION_COPY.sorts[distanceSort];
  const allCranes = orderedRecommendationCranes(recommendations, distanceSort);
  const matching = filterRecommended(cranesLocatedIn(allCranes, fromText), true, searchText);
  const cranes = matching.slice(0, shown);
  const total = cranes.length;
  const matchCount = matching.length;
  const hiddenCount = matchCount - total;
  const filteredOut = allCranes.length > 0 && matchCount === 0 && (Boolean(fromText.trim()) || Boolean(searchText.trim()));
  // Only ticks that are still on the visible list count: a crane filtered out by
  // "From" must not silently receive an RFQ.
  const checkedCranes = matching.filter((crane) => checkedIds.has(crane.craneId));
  const checkedVendors = new Set(checkedCranes.map((crane) => crane.vendorId)).size;
  const allChecked = total > 0 && checkedCranes.length === total;
  // Nothing ticked: the footer offers the vendors of every crane on the list as
  // filtered, never every approved vendor (that stays an opt-in in the dialog).
  const recommendedVendors = new Set(matching.map((crane) => crane.vendorId)).size;
  // The same numbering the map uses for its multi-route view: ticked cranes
  // with a pin, in list order, once there are two of them and a pinned site.
  const pinnedTicked = checkedCranes.filter(
    (crane) => Number.isFinite(crane.latitude ?? NaN) && Number.isFinite(crane.longitude ?? NaN),
  );
  const siteHasPin =
    typeof recommendations?.site.latitude === "number" &&
    typeof recommendations?.site.longitude === "number";
  const routeNumbers = new Map(
    siteHasPin && pinnedTicked.length >= 2
      ? pinnedTicked.map((crane, index) => [crane.craneId, index + 1] as const)
      : [],
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      {showHeader ? (
      <div className="shrink-0 border-b border-ink-800 px-4 pt-3 pb-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="min-w-0 truncate text-[16px] leading-tight font-semibold text-white">
            <span className="sr-only">Recommendations for </span>
            {line ? lineReference(line) : "Selected line"}
          </h2>
          <button
            type="button"
            onClick={onClear}
            className="flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-[13px] text-neutral-400 transition-colors hover:bg-ink-850 hover:text-white"
          >
            <X className="size-3" aria-hidden />
            Browse all
          </button>
        </div>
        {line ? (
          <>
            <p className="mt-0.5 truncate text-[14px] text-neutral-300">
              {line.craneTypeName ?? line.craneTypeCode ?? "Crane type not set"} · {capacityText(line)}
              {line.shipToCity ? ` · ${line.shipToCity}` : ""}
            </p>
            <p className="mt-0.5 truncate text-[13px] text-neutral-500">
              {startText(line)} · {durationText(line)}
            </p>
          </>
        ) : null}

        <div
          role="group"
          aria-label="Sort recommended cranes"
          className="mt-2.5 flex rounded-lg bg-ink-850 p-0.5"
        >
          {DISTANCE_SORT_OPTIONS.map((option) => (
            <button
              key={option.value}
              type="button"
              aria-pressed={distanceSort === option.value}
              onClick={() => onDistanceSortChange(option.value)}
              className={cn(
                "min-w-0 flex-1 truncate rounded-md px-2 py-1 text-[13px] font-medium transition-colors",
                distanceSort === option.value
                  ? "bg-ink-900 text-white shadow-sm ring-1 ring-ink-800"
                  : "text-neutral-400 hover:text-white",
              )}
            >
              {option.label}
              {option.suffix ? ` ${option.suffix}` : ""}
            </button>
          ))}
        </div>
      </div>
      ) : null}

      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
        {awarded && lineRfq ? (
          <Alert tone="success" title="RFQ awarded">
            <p>
              <Link to="/app/rfqs/$rfqId" params={{ rfqId: lineRfq.id }} className="font-medium underline underline-offset-2">
                {lineRfq.rfqNumber}
              </Link>{" "}
              has been awarded, so sourcing for this line is finished. New cranes cannot be requested on it.
            </p>
          </Alert>
        ) : isError ? (
          <Alert tone="error" title="Could not load recommendations">
            <p>{error?.message}</p>
            <button
              type="button"
              onClick={onRetry}
              className="mt-2 rounded-md border border-red-400/40 px-2 py-1 text-[14px] font-medium text-red-700 hover:bg-red-500/10"
            >
              Try again
            </button>
          </Alert>
        ) : isPending || !recommendations ? (
          <div className="space-y-2" aria-hidden>
            {[0, 1, 2, 3, 4].map((index) => (
              <Skeleton key={index} className="h-[112px] w-full" />
            ))}
          </div>
        ) : (
          <>
            {notice ? (
              <div id={noticeId} className="mb-3">
                <Alert tone="info" title="Check before you commit">
                  {notice}
                </Alert>
              </div>
            ) : null}

            {/* Two slim rows, not four: the list is what the pane is for. */}
            <div className="mb-2 flex items-center gap-2">
              <input
                type="search"
                value={searchText}
                onChange={(event) => onSearchChange(event.target.value)}
                placeholder="Search serial number or vendor"
                className="h-8 min-w-0 flex-1 rounded-lg border border-ink-800 bg-ink-850 px-3 text-[14px] text-neutral-100 placeholder:text-neutral-500 focus:border-ink-700 focus:outline-none"
              />
              {mode === "technical" ? (
                <RefreshButton lineId={lineId} onModeChange={onModeChange} />
              ) : null}
            </div>

            <div className="mb-2 flex items-center gap-2 px-0.5 text-[13px]">
              {total > 0 && !filteredOut ? (
                <input
                  type="checkbox"
                  checked={allChecked}
                  onChange={() =>
                    onSetChecked(allChecked ? [] : cranes.map((crane) => crane.craneId))
                  }
                  aria-label={`Select all ${total}${hiddenCount > 0 ? " shown" : ""} cranes to send an RFQ`}
                  title="Select all to send an RFQ"
                  className="size-3.5 shrink-0 accent-accent-500"
                />
              ) : null}
              <p className="min-w-0 flex-1 truncate text-neutral-500" title={sortCopy.hint}>
                <span className="font-medium text-neutral-200">
                  {hiddenCount > 0 ? `${total} of ${matchCount}` : total} crane{matchCount === 1 ? "" : "s"}
                  {fromText.trim() ? ` in ${fromText.trim()}` : ""}
                </span>
                {" · "}
                {sortCopy.hint}
              </p>
              <span className="shrink-0 text-neutral-500" title={recommendations.capacitySummary}>
                {recommendations.evaluatedAt
                  ? recommendations.snapshotId
                    ? evaluatedLabel(recommendations.evaluatedAt)
                    : "Live evaluation"
                  : null}
              </span>
            </div>

            {filteredOut ? (
              <EmptyState
                icon={<SlidersHorizontal className="size-4" aria-hidden />}
                title={fromText.trim() ? `No cranes in ${fromText.trim()}` : "No cranes match your filters"}
                description={
                  fromText.trim()
                    ? "None of the recommended cranes are located there. Try a nearby city or clear it."
                    : "None of the recommended cranes pass the filters. Widen them or clear them."
                }
                className="px-0 py-10 [&_p]:text-neutral-200 [&_p:last-child]:text-neutral-500"
                action={
                  <button
                    type="button"
                    onClick={() => {
                      onFromChange("");
                    }}
                    className="rounded-lg border border-ink-700 px-3 py-1.5 text-[14px] font-medium text-neutral-300 transition-colors hover:bg-ink-850 hover:text-white"
                  >
                    {fromText.trim() ? "Clear From" : "Clear search"}
                  </button>
                }
              />
            ) : total === 0 ? (
              <EmptyState
                icon={<SlidersHorizontal className="size-4" aria-hidden />}
                title="No crane passes the technical check"
                description="Check the line's crane type and capacity, or press Refresh to re-run the evaluation."
                className="px-0 py-10 [&_p]:text-neutral-200 [&_p:last-child]:text-neutral-500"
              />
            ) : (
              <>
              <ul className="space-y-2">
                {cranes.map((crane) => (
                  <RecommendationRow
                    key={crane.craneId}
                    crane={crane}
                    checked={checkedIds.has(crane.craneId)}
                    routeNumber={routeNumbers.get(crane.craneId) ?? null}
                    rfqRemark={
                      lineRfq && askedState.has(crane.craneId)
                        ? { rfqNumber: lineRfq.rfqNumber, state: askedState.get(crane.craneId)! }
                        : null
                    }
                    onToggleChecked={onToggleChecked}
                    selected={crane.craneId === selectedCraneId}
                    route={route && route.craneId === crane.craneId ? route : null}
                    onSelect={onSelect}
                  />
                ))}
              </ul>
              {hiddenCount > 0 ? (
                <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => setShown((count) => count + RECOMMENDED_PAGE_SIZE)}
                    className="rounded-lg border border-ink-700 bg-ink-850 px-3 py-2 text-[14px] font-medium text-neutral-200 transition-colors hover:bg-ink-800 hover:text-white"
                  >
                    Show {Math.min(RECOMMENDED_PAGE_SIZE, hiddenCount)} more
                  </button>
                  {hiddenCount > RECOMMENDED_PAGE_SIZE ? (
                    <button
                      type="button"
                      onClick={() => setShown(matchCount)}
                      className="rounded-lg px-3 py-2 text-[14px] font-medium text-accent-400 transition-colors hover:text-white"
                    >
                      Show all {matchCount}
                    </button>
                  ) : null}
                </div>
              ) : null}
              </>
            )}
          </>
        )}
      </div>

      {awarded ? null : checkedCranes.length > 0 ? (
        <div className="flex shrink-0 items-center justify-between gap-3 border-t border-ink-800 bg-ink-900 px-4 py-2">
          <p className="min-w-0 text-[14px] text-neutral-400">
            <span className="font-semibold text-white tabular-nums">{checkedCranes.length}</span>{" "}
            crane{checkedCranes.length === 1 ? "" : "s"} ·{" "}
            <span className="font-semibold text-white tabular-nums">{checkedVendors}</span> vendor
            {checkedVendors === 1 ? "" : "s"}
            <button
              type="button"
              onClick={() => onSetChecked([])}
              className="ml-2 text-neutral-500 underline-offset-2 hover:text-white hover:underline"
            >
              Untick all
            </button>
          </p>
          <button
            type="button"
            onClick={() => {
              setSendScope("ticked");
              setSendOpen(true);
            }}
            disabled={coverageQuery.isPending}
            className="btn-gradient flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-2 text-[14px] font-semibold text-[#fff] disabled:opacity-50"
          >
            <Mail className="size-3.5" aria-hidden />
            {lineRfq
              ? newOnRfq(checkedCranes) > 0
                ? `Add ${newOnRfq(checkedCranes)} to ${lineRfq.rfqNumber}`
                : `Already on ${lineRfq.rfqNumber}`
              : `Email ${checkedVendors} vendor${checkedVendors === 1 ? "" : "s"}`}
          </button>
        </div>
      ) : recommendations && recommendedVendors > 0 ? (
        <div className="flex shrink-0 items-center justify-between gap-3 border-t border-ink-800 bg-ink-900 px-4 py-2">
          <p className="min-w-0 text-[14px] text-neutral-400">Tick cranes to email only their vendors</p>
          <button
            type="button"
            onClick={() => {
              setSendScope("recommended");
              setSendOpen(true);
            }}
            disabled={coverageQuery.isPending}
            className="flex shrink-0 items-center gap-1.5 rounded-lg border border-ink-700 px-3 py-2 text-[14px] font-semibold text-neutral-200 transition-colors hover:bg-ink-850 hover:text-white disabled:opacity-50"
          >
            <Mail className="size-3.5" aria-hidden />
            {lineRfq
              ? newOnRfq(matching) > 0
                ? `Add ${newOnRfq(matching)} recommended to ${lineRfq.rfqNumber}`
                : `All on ${lineRfq.rfqNumber}`
              : `Email ${recommendedVendors} recommended vendor${recommendedVendors === 1 ? "" : "s"}`}
          </button>
        </div>
      ) : null}

      <SendRfqDialog
        open={sendOpen}
        onOpenChange={setSendOpen}
        lineId={lineId}
        lineLabel={line ? lineReference(line) : "Selected line"}
        cranes={sendScope === "recommended" ? matching : checkedCranes}
        craneScope={sendScope === "recommended" ? "recommended" : "selected"}
        onSent={() => onSetChecked([])}
        coverage={coverage}
      />
    </div>
  );
}

/**
 * One crane. The server only recommends AVAILABLE cranes, so no availability
 * status is repeated on the row. Only the exceptions (below capacity, location
 * unverified, stale) are drawn as badges, keeping a list of good options calm.
 *
 * The crane type is not repeated per row: the header already says what the line
 * asked for. Vendor and place share one line.
 */
function RecommendationRow({
  crane,
  checked,
  routeNumber,
  rfqRemark,
  onToggleChecked,
  selected,
  route,
  onSelect,
}: {
  crane: RecommendationCrane;
  checked: boolean;
  /** Set when this crane is already asked on the line's RFQ. */
  rfqRemark: { rfqNumber: string; state: LineCraneRfqState } | null;
  /**
   * With two or more cranes ticked the map draws a numbered, coloured road to
   * each; the tick wears the same number and colour so list and map pair up.
   */
  routeNumber: number | null;
  onToggleChecked: (craneId: string) => void;
  selected: boolean;
  /** Only the selected crane has a fetched route. */
  route: RouteSummary | null;
  onSelect: (craneId: string) => void;
}) {
  const place = `${crane.currentLocation}${crane.stateName ? `, ${crane.stateName}` : ""}`;
  const routeColour =
    routeNumber !== null ? MULTI_COLOURS[(routeNumber - 1) % MULTI_COLOURS.length] : undefined;
  const specs = [
    [crane.make, crane.model].filter(Boolean).join(" "),
    crane.yom ? String(crane.yom) : null,
    crane.mainBoomM ? `${crane.mainBoomM} m boom` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <li
      id={`crane-row-${crane.craneId}`}
      className={cn(
        "flex items-start gap-3 rounded-xl border px-3.5 py-3.5 transition-colors",
        // Selected (shown on the map) is a white outline; ticked (in the RFQ)
        // is the accent edge and tint. A crane can be both.
        selected
          ? "border-white ring-1 ring-white"
          : checked
            ? "border-accent-500/70"
            : "border-ink-800 hover:border-ink-700",
        checked ? "bg-accent-500/5" : selected ? "bg-ink-850" : "bg-ink-900 hover:bg-ink-850",
      )}
    >
      <button
        type="button"
        role="checkbox"
        aria-checked={checked}
        onClick={() => onToggleChecked(crane.craneId)}
        aria-label={`Send RFQ to ${crane.vendorName} for ${craneCodeText(crane.craneCode, crane.serialRegistrationNo)}`}
        title={checked ? "Remove from the RFQ" : "Add this crane's vendor to the RFQ"}
        className={cn(
          "mt-3 flex size-6 shrink-0 items-center justify-center rounded-full border-2 text-[12px] font-bold text-[#fff]",
          "transition-[background-color,border-color,scale] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.9]",
          checked ? "border-transparent" : "border-ink-700 hover:border-neutral-400",
          checked && !routeColour && "bg-accent-500",
        )}
        style={routeColour ? { backgroundColor: routeColour } : undefined}
      >
        {checked ? (routeNumber ?? <Check className="size-3.5" strokeWidth={3} aria-hidden />) : null}
      </button>

      <button
        type="button"
        onClick={() => onSelect(crane.craneId)}
        aria-pressed={selected}
        className="min-w-0 flex-1 text-left"
      >
        <div className="flex items-start gap-3">
          <span
            className={cn(
              "flex size-12 shrink-0 flex-col items-center justify-center rounded-xl border",
              selected
                ? "border-white bg-white text-ink-950"
                : "border-ink-700 bg-ink-850 text-white",
            )}
          >
            <span className="text-[17px] leading-none font-semibold tabular-nums">
              {Math.round(crane.capacityT)}
            </span>
            <span className="mt-1 text-[11px] font-semibold tracking-[0.14em] text-neutral-500">
              TON
            </span>
          </span>

          <span className="min-w-0 flex-1">
            <span className="flex items-baseline justify-between gap-3">
              <span className="min-w-0 truncate text-[16px] leading-snug font-semibold text-neutral-100">
                <CraneCode code={crane.craneCode} />{crane.serialRegistrationNo}
              </span>
              <span
                className={cn(
                  "shrink-0 text-[16px] leading-snug font-semibold text-neutral-100 tabular-nums",
                  route?.loading && "opacity-60",
                )}
              >
                {route ? route.distanceLabel : listDistanceLabel(crane)}
              </span>
            </span>
            <span className="flex items-baseline justify-between gap-3">
              <span className="min-w-0 truncate text-[14px] leading-snug text-neutral-400">
                {specs || "Make and model not set"}
              </span>
              <span
                className={cn(
                  "shrink-0 text-[12px]",
                  route?.fallback ? "text-amber-700" : "text-neutral-500",
                )}
              >
                {route ? route.methodLabel : listMethodLabel(crane)}
              </span>
            </span>
            <span className="mt-0.5 block truncate text-[14px] leading-snug text-neutral-500">
              {crane.vendorName} · {place}
            </span>
          </span>
        </div>

        <span className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1.5 border-t border-ink-800 pt-2.5">
          <span
            className={cn(
              "mr-auto flex items-center gap-1.5 text-[13px]",
              crane.stale ? "text-amber-700" : "text-neutral-500",
            )}
            title={crane.stale ? "This crane's details have not been confirmed recently" : undefined}
          >
            <Clock className="size-3.5 shrink-0" aria-hidden />
            {updatedLabel(crane)}
          </span>
          {crane.belowRequiredCapacity ? (
            <Badge tone="amber" className="px-2 py-0 text-[12px]">
              {RECOMMENDATION_COPY.belowCapacity}
            </Badge>
          ) : null}
          {crane.locationUnverified ? (
            <Badge tone="amber" className="px-2 py-0 text-[12px]">
              Location unverified
            </Badge>
          ) : null}
        </span>

        {rfqRemark ? (
          <span className="mt-2 flex items-center gap-1.5 text-[13px] leading-snug text-blue-700">
            <Mail className="size-3.5 shrink-0" aria-hidden />
            {rfqRemark.state === "asked"
              ? `Asked on ${rfqRemark.rfqNumber} · awaiting quote`
              : rfqRemark.state === "quoted"
                ? `Quoted on ${rfqRemark.rfqNumber}`
                : rfqRemark.state === "awarded"
                  ? `Awarded on ${rfqRemark.rfqNumber}`
                  : `Closed on ${rfqRemark.rfqNumber} · no quote`}
          </span>
        ) : null}

        {crane.boomWarnings.length > 0 ? (
          <span className="mt-2 block text-[13px] leading-snug text-amber-700">
            {crane.boomWarnings.join(" · ")}
          </span>
        ) : null}
      </button>
    </li>
  );
}

/**
 * Refresh is the technical snapshot's own control: it re-runs the engine and
 * replaces the stored list, which is why it does not exist on the live Distance
 * tab.
 */
function RefreshButton({
  lineId,
  onModeChange,
}: {
  lineId: string;
  onModeChange: (mode: RecommendationMode) => void;
}) {
  const queryClient = useQueryClient();
  const [note, setNote] = useState<string | null>(null);
  const refresh = useMutation({
    mutationFn: () => refreshLineRecommendations(lineId),
    onSuccess: (data: LineRecommendationsResponse) => {
      setNote(null);
      queryClient.setQueryData(["enquiries", "recommendations", lineId, "technical", "v2"], data);
      onModeChange("technical");
    },
    onError: (error: Error) => setNote(error.message),
  });

  return (
    <div className="flex shrink-0 flex-col items-end gap-1">
      <button
        type="button"
        onClick={() => refresh.mutate()}
        disabled={refresh.isPending}
        className="flex items-center gap-1 rounded-md border border-ink-800 px-2 py-1 text-[13px] font-medium text-neutral-400 transition-colors hover:bg-ink-850 hover:text-white disabled:opacity-50"
      >
        <RefreshCw className={cn("size-3", refresh.isPending && "animate-spin")} aria-hidden />
        {refresh.isPending ? "Evaluating…" : "Refresh"}
      </button>
      {note ? <p className="max-w-40 text-right text-[13px] text-red-700">{note}</p> : null}
    </div>
  );
}
