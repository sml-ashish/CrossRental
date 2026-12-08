import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useNavigate, useRouterState, useSearch } from "@tanstack/react-router";
import { useQueries, useQuery } from "@tanstack/react-query";
import { Check, ChevronDown, MapPin, SlidersHorizontal, X } from "lucide-react";
import {
  discoveryFacets,
  formatDriveTime,
  formatKm,
  formatRouteDistance,
  cranesLocatedIn,
  getLineRoute,
  orderedRecommendationCranes,
  filterRecommended,
  searchDiscovery,
  toDisplayCrane,
  DISTANCE_SORT_OPTIONS,
  type DiscoveryAvailability,
  type DiscoveryCrane,
  type DiscoveryFilters,
  type RecommendationCrane,
  type RecommendationMode,
  type DistanceSort,
} from "@/lib/discovery";
import {
  GoogleCraneMap,
  type GoogleMapRoute,
  type GoogleMapMultiRoute,
} from "@/components/google-crane-map";
import { craneFill, craneStatusLabel } from "@/lib/craneStatus";
import { PageBackButton } from "@/components/ui/page-back-button";
import {
  LinePanel,
  capacityText,
  durationText,
  lineReference,
  startText,
  useRaisableLines,
} from "@/components/discovery/line-panel";
import type { RaisableLine } from "@/lib/enquiries";
import {
  RecommendationPanel,
  useLineRecommendations,
} from "@/components/discovery/recommendation-panel";
import { RouteCard, type RouteSummary } from "@/components/discovery/route-card";
import { useAuth } from "@/lib/auth";
import { Field, TextInput } from "@/components/ui/form";
import { cn } from "@/lib/cn";
import { useDiscoveryTheme } from "@/lib/discoveryTheme";

/**
 * Find cranes — manual vendor discovery (P4, BPD 6.8 / 5.9).
 *
 * A browse across every approved vendor's fleet with no enquiry in view, laid
 * out as a workspace rather than a page: the map is the screen, the list is a
 * rail beside it, and a crane is the same object whether it is a pin, a row or
 * the card floating over the map. The screen fills the viewport below the shared
 * application header — which stays put, navigation and all — because a map
 * squeezed into a 1440px column with a page header above it is a map nobody can
 * read, but a screen that replaces the navigation strands the person on it.
 *
 * Filters apply live — there is no Search button in this workspace. Text is
 * debounced so typing does not fire a request per keystroke, and the previous
 * result set stays on screen while the next one loads, so the map does not blink
 * empty between two filter changes.
 *
 * The whole view is shareable: filters and the selected crane live in the URL.
 */

interface FilterState {
  /** "From": where the cranes are — a city or state. */
  location: string;
  craneType: string;
  capacityT: string;
  availability: DiscoveryAvailability | "";
  vendorName: string;
  yomFrom: string;
  yomTo: string;
  siteLocation: string;
  availableFrom: string;
  availableTo: string;
}

const EMPTY_FILTERS: FilterState = {
  location: "",
  craneType: "",
  capacityT: "",
  availability: "",
  vendorName: "",
  yomFrom: "",
  yomTo: "",
  siteLocation: "",
  availableFrom: "",
  availableTo: "",
};

/** The fields that live behind "More" — used for the badge on that button. */
const MORE_FIELDS: Array<keyof FilterState> = [
  "location",
  "vendorName",
  "yomFrom",
  "yomTo",
  "availableFrom",
  "availableTo",
];

function toQuery(filters: FilterState): DiscoveryFilters {
  const query: DiscoveryFilters = {};
  if (filters.location.trim()) query.location = filters.location.trim();
  if (filters.craneType) query.craneType = filters.craneType;
  if (filters.capacityT) query.capacityT = filters.capacityT;
  if (filters.availability) query.availability = filters.availability;
  if (filters.vendorName.trim()) query.vendorName = filters.vendorName.trim();
  if (filters.yomFrom) query.yomFrom = filters.yomFrom;
  if (filters.yomTo) query.yomTo = filters.yomTo;
  if (filters.siteLocation.trim()) query.siteLocation = filters.siteLocation.trim();
  // The hire window is a pair. One date has no period to test a booking
  // against, so a half-filled window is simply not applied.
  if (filters.availableFrom && filters.availableTo) {
    query.availableFrom = filters.availableFrom;
    query.availableTo = filters.availableTo;
  }
  return query;
}

/**
 * The URL is the state, parsed once on mount.
 *
 * A shared link has to open the same search, so the query string is read into
 * the initial state rather than kept in sync afterwards; the view then writes
 * the URL back on every change. Reading it on every render would fight the
 * debounce, and a filter you are halfway through typing is not a filter yet.
 */
function fromSearch(search: Record<string, unknown>): FilterState {
  const next: FilterState = { ...EMPTY_FILTERS };
  const record = next as unknown as Record<string, string>;
  for (const key of Object.keys(EMPTY_FILTERS) as Array<keyof FilterState>) {
    const value = search[key];
    // The router parses the query string as JSON, so `?capacityT=400` arrives
    // as a number, not the text the input holds. Reading only strings silently
    // dropped every numeric filter a shared link carried.
    if (typeof value === "string" && value !== "") record[key] = value;
    else if (typeof value === "number" && Number.isFinite(value)) record[key] = String(value);
  }
  const availability = record.availability ?? "";
  next.availability = (
    ["AVAILABLE", "RESERVED", "UNDER_MAINTENANCE"] as string[]
  ).includes(availability)
    ? (availability as DiscoveryAvailability)
    : "";
  return next;
}

function toSearch(
  filters: FilterState,
  craneId: string | null,
  lineId: string | null,
  mode: RecommendationMode,
): Record<string, string> {
  const search: Record<string, string> = {};
  for (const [key, value] of Object.entries(filters)) {
    if (typeof value !== "string" || value.trim() === "") continue;
    if ((key === "availableFrom" || key === "availableTo") && !filters.availableFrom) continue;
    if ((key === "availableFrom" || key === "availableTo") && !filters.availableTo) continue;
    search[key] = value;
  }
  // The enquiry choice is part of the shareable view, but only when it is on:
  // a plain browse must not grow a `mode=technical` it never asked for.
  if (lineId) {
    search.line = lineId;
    search.mode = mode;
  }
  if (craneId) search.crane = craneId;
  return search;
}

/**
 * Identity of the part of the query string this screen owns, normalised through
 * the same parse/serialise pair the component uses, so a write of ours and the
 * router's echo of it compare equal.
 */
function searchKeyOf(search: Record<string, unknown>): string {
  const craneId = typeof search.crane === "string" ? search.crane : null;
  const lineId = typeof search.line === "string" && search.line !== "" ? search.line : null;
  const mode: RecommendationMode = search.mode === "distance" ? "distance" : "technical";
  return JSON.stringify(toSearch(fromSearch(search), craneId, lineId, mode));
}

/**
 * The filters that still apply to an enquiry's recommended cranes. Status and
 * crane type are not here: the server already recommends only AVAILABLE cranes
 * of the exact type on the selected line, so those controls are hidden. The
 * remaining fields narrow the ranked list on the client rather than re-query.
 */
function lineFilterActive(filters: FilterState): boolean {
  return Boolean(
    filters.capacityT.trim() ||
      filters.vendorName.trim() ||
      filters.yomFrom.trim() ||
      filters.yomTo.trim() ||
      (filters.availableFrom && filters.availableTo),
  );
}

function matchesLineFilters(crane: RecommendationCrane, filters: FilterState): boolean {
  const capacity = Number(filters.capacityT);
  if (filters.capacityT.trim() && Number.isFinite(capacity)) {
    if (crane.capacityT < capacity) return false;
  }

  const vendor = filters.vendorName.trim().toLowerCase();
  if (vendor && !crane.vendorName.toLowerCase().includes(vendor)) return false;

  const yomFrom = Number(filters.yomFrom);
  const yomTo = Number(filters.yomTo);
  if (filters.yomFrom.trim() && Number.isFinite(yomFrom) && (crane.yom === null || crane.yom < yomFrom)) {
    return false;
  }
  if (filters.yomTo.trim() && Number.isFinite(yomTo) && (crane.yom === null || crane.yom > yomTo)) {
    return false;
  }

  // Hire window: the crane must already be free by the first day. A crane with
  // no stated free-from date counts only when it is available right now.
  if (filters.availableFrom && filters.availableTo) {
    if (crane.availableFrom) {
      if (crane.availableFrom.slice(0, 10) > filters.availableFrom) return false;
    } else if (crane.currentStatus !== "AVAILABLE") {
      return false;
    }
  }
  return true;
}

/** Standard crane capacities, in tonnes, offered by the capacity filter. */
const CAPACITY_STEPS_T = [
  10, 20, 25, 30, 40, 50, 60, 75, 80, 100, 120, 150, 200, 250, 300, 400, 500, 600, 800, 1000,
];

/**
 * The capacity dropdown's options. A shared link or an old filter can carry a
 * tonnage that is not one of the standard steps; it is kept as an option so the
 * select shows it instead of silently going blank.
 */
function capacityOptions(current: string): Array<{ value: string; label: string }> {
  const steps = new Set(CAPACITY_STEPS_T.map(String));
  const values = [...CAPACITY_STEPS_T.map(String)];
  const trimmed = current.trim();
  if (trimmed && !steps.has(trimmed) && Number.isFinite(Number(trimmed))) {
    values.push(trimmed);
    values.sort((a, b) => Number(a) - Number(b));
  }
  return values.map((value) => ({ value, label: `${value} t` }));
}

function countMore(filters: FilterState): number {
  return MORE_FIELDS.filter((key) => {
    const value = filters[key];
    if (key === "availableFrom" || key === "availableTo") {
      return Boolean(filters.availableFrom && filters.availableTo);
    }
    return typeof value === "string" && value.trim() !== "";
  }).length;
}

type ResultData = Awaited<ReturnType<typeof searchDiscovery>>;

function flatten(data: ResultData | undefined): DiscoveryCrane[] {
  if (!data) return [];
  return [...data.groups.flatMap((group) => group.cranes), ...data.unverified];
}

function greeting(now = new Date()): string {
  const hour = now.getHours();
  if (hour < 12) return "Good morning";
  if (hour < 17) return "Good afternoon";
  return "Good evening";
}

/** Shared empty tick set, so a line with no ticks keeps a stable identity. */
const NO_TICKS: ReadonlySet<string> = new Set();

export function DiscoveryPage() {
  const { user } = useAuth();
  const [theme, toggleTheme] = useDiscoveryTheme();
  const navigate = useNavigate();
  const routeSearch = useSearch({ strict: false }) as Record<string, unknown>;
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  /**
   * The router can render this screen before it commits the destination, so a
   * deep link from another screen (the enquiry's "Find cranes") arrives one
   * render late: the first read is still the previous screen's query string.
   * These refs let the screen tell "the URL changed underneath me" apart from
   * "I wrote this URL myself", so a late commit is followed rather than
   * overwritten — and back/forward follows the URL too.
   */
  const routeKey = searchKeyOf(routeSearch);
  const lastRouteKey = useRef(routeKey);
  const lastWrittenKey = useRef<string | null>(null);

  const [filters, setFilters] = useState<FilterState>(() => fromSearch(routeSearch));
  const [committed, setCommitted] = useState<FilterState>(() => fromSearch(routeSearch));
  const [selectedCraneId, setSelectedCraneId] = useState<string | null>(() =>
    typeof routeSearch.crane === "string" ? routeSearch.crane : null,
  );
  const [lineId, setLineId] = useState<string | null>(() =>
    typeof routeSearch.line === "string" && routeSearch.line !== "" ? routeSearch.line : null,
  );
  // The list is always the technical one; distance only re-orders it.
  const [mode, setMode] = useState<RecommendationMode>("technical");
  const [distanceSort, setDistanceSort] = useState<DistanceSort>("best");
  /** Which of the server's route options is highlighted. Null = the primary. */
  const [selectedRouteId, setSelectedRouteId] = useState<string | null>(null);
  /**
   * Cranes ticked in the recommendation list, to send an RFQ to their vendors.
   * Kept per line, so switching to another line and back never loses a
   * half-built RFQ.
   */
  const [checkedByLine, setCheckedByLine] = useState<Record<string, ReadonlySet<string>>>({});
  const checkedIds = useMemo<ReadonlySet<string>>(
    () => (lineId ? (checkedByLine[lineId] ?? NO_TICKS) : NO_TICKS),
    [checkedByLine, lineId],
  );
  const setCheckedIds = (update: (prev: ReadonlySet<string>) => ReadonlySet<string>) => {
    if (!lineId) return;
    setCheckedByLine((all) => ({ ...all, [lineId]: update(all[lineId] ?? NO_TICKS) }));
  };
  const [searchText, setSearchText] = useState("");
  const [lineSheetOpen, setLineSheetOpen] = useState(false);

  // The phone/tablet sheet. Height is a percentage so it survives rotation and
  // the on-screen keyboard; dragging snaps to one of three sizes.
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{
    pointerId: number;
    startY: number;
    startPct: number;
    viewport: number;
  } | null>(null);
  const [sheetPct, setSheetPct] = useState(52);
  const [sheetDragging, setSheetDragging] = useState(false);
  const [reduceMotion, setReduceMotion] = useState(false);
  const [isDesktop, setIsDesktop] = useState(
    () => typeof window !== "undefined" && window.matchMedia("(min-width: 1280px)").matches,
  );

  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReduceMotion(query.matches);
    const onChange = () => setReduceMotion(query.matches);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);

  /**
   * One layout at a time.
   *
   * The desktop two-pane layout and the phone sheet both draw a Leaflet map.
   * Hiding one with CSS would still mount it, giving a second map with its own
   * tiles, markers and route fetch. The media query decides which branch mounts
   * at all.
   */
  useEffect(() => {
    const query = window.matchMedia("(min-width: 1280px)");
    setIsDesktop(query.matches);
    const onChange = () => setIsDesktop(query.matches);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);

  // Picking a crane on a phone collapses the list so the route is visible.
  useEffect(() => {
    if (selectedCraneId) setSheetPct(42);
  }, [selectedCraneId]);

  useEffect(() => {
    if (routeKey === lastRouteKey.current) return;
    lastRouteKey.current = routeKey;
    // Our own write coming back through the router; state already matches.
    if (routeKey === lastWrittenKey.current) return;
    const next = fromSearch(routeSearch);
    setFilters(next);
    setCommitted(next);
    setLineId(
      typeof routeSearch.line === "string" && routeSearch.line !== ""
        ? routeSearch.line
        : null,
    );
    setMode("technical");
    setSelectedCraneId(
      typeof routeSearch.crane === "string" ? routeSearch.crane : null,
    );
  }, [routeKey, routeSearch]);

  // Typing should not fire a request per keystroke, but a chip should feel
  // instant; 220ms is short enough to feel immediate and long enough to coalesce
  // a typed word.
  useEffect(() => {
    if (filters === committed) return;
    const timer = window.setTimeout(() => setCommitted(filters), 220);
    return () => window.clearTimeout(timer);
  }, [filters, committed]);

  // Shareable view. `replace` keeps a filter change from filling the back stack.
  //
  // A cross-screen deep link can render this screen before the destination is
  // committed, with the previous screen's location still current. Writing then
  // would replace the incoming URL with an empty one before it lands, so the
  // write only happens once this screen is the location.
  useEffect(() => {
    if (pathname !== "/app/discovery") return;
    const search = toSearch(committed, selectedCraneId, lineId, mode);
    lastWrittenKey.current = JSON.stringify(search);
    void navigate({ to: "/app/discovery", search, replace: true });
  }, [committed, selectedCraneId, lineId, mode, navigate, pathname]);

  const facets = useQuery({ queryKey: ["discovery", "facets"], queryFn: discoveryFacets });

  // The line picker and its recommendations. The panel and this screen share
  // the same query keys, so the list is fetched once and both see it.
  const raisable = useRaisableLines();
  const recommendationQuery = useLineRecommendations(lineId, mode);
  // Only a selected enquiry has recommendations. Once it is cleared the query's
  // last answer can linger in the cache, and with it the old job site's pin.
  const recommendations = lineId ? recommendationQuery.data?.recommendations : undefined;

  const committedQuery = useMemo(() => toQuery(committed), [committed]);
  const results = useQuery({
    queryKey: ["discovery", "search", committedQuery],
    queryFn: () => searchDiscovery(committedQuery),
    // A chosen line answers the question already; browsing behind it would
    // fetch a second, irrelevant fleet and fight the map's fitBounds.
    enabled: !lineId,
    placeholderData: (previous) => previous,
  });

  const set = <K extends keyof FilterState>(key: K, value: FilterState[K]) =>
    setFilters((prev) => ({ ...prev, [key]: value }));

  const data = results.data;
  const browseCranes = useMemo(() => flatten(data), [data]);
  const recommendedCranes = useMemo(
    () =>
      filterRecommended(
        cranesLocatedIn(orderedRecommendationCranes(recommendations, distanceSort), filters.location),
        true,
        searchText,
      )
        .filter((crane) => matchesLineFilters(crane, filters))
        .map(toDisplayCrane),
    [recommendations, filters, distanceSort, searchText],
  );
  const cranes = lineId ? recommendedCranes : browseCranes;
  const highlightedCraneId = selectedCraneId;
  const selectedCrane = cranes.find((crane) => crane.craneId === selectedCraneId) ?? null;

  const selectedLine = useMemo(
    () => raisable.data?.lines.find((line) => line.id === lineId) ?? null,
    [raisable.data, lineId],
  );

  const sitePoint = useMemo(() => {
    if (recommendations) {
      const { latitude, longitude } = recommendations.site;
      if (typeof latitude === "number" && typeof longitude === "number") {
        return { latitude, longitude };
      }
      return null;
    }
    // A line answers its own site; browsing has no job site at all, so nothing
    // from a previous enquiry (or a stale browse query) is drawn.
    return null;
  }, [recommendations, lineId]);

  const craneHasPin =
    selectedCrane !== null &&
    Number.isFinite(Number(selectedCrane.latitude ?? NaN)) &&
    Number.isFinite(Number(selectedCrane.longitude ?? NaN));

  /**
   * The server draws the route, not the browser.
   *
   * The query runs for any selected crane. An end without a stored pin (the job
   * site or the crane) is worked out from its place name by the server, as
   * Google Maps would, and the answer says so (`originEstimated` /
   * `destinationEstimated`),
   * and TanStack cancels a stale request through the `AbortSignal` when the
   * selection changes quickly. The previous response is kept as placeholder data
   * so the map can fade the old shape instead of blinking empty.
   */
  const routeQuery = useQuery({
    queryKey: ["discovery", "route", lineId, selectedCraneId],
    queryFn: ({ signal }) =>
      getLineRoute(lineId as string, selectedCraneId as string, signal),
    enabled: Boolean(lineId && selectedCraneId),
    staleTime: 10 * 60_000,
    retry: false,
    placeholderData: (previous) => previous,
  });

  // When the route placed an unpinned job site, the server saves that pin. The
  // list was built without it, so ask for it again once per line: that is what
  // gives every other crane its distance.
  const sitePinnedByRoute = Boolean(
    lineId && !sitePoint && !routeQuery.isPlaceholderData && routeQuery.data?.origin,
  );
  const refreshedSiteFor = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!sitePinnedByRoute || !lineId || refreshedSiteFor.current.has(lineId)) return;
    refreshedSiteFor.current.add(lineId);
    void recommendationQuery.refetch();
    void raisable.refetch();
  }, [sitePinnedByRoute, lineId, recommendationQuery, raisable]);

  const routeLoading = routeQuery.isFetching || routeQuery.isPlaceholderData;
  // Placeholder data belongs to the previous crane: useful as a faded map shape,
  // never as this crane's distance or labels.
  const currentRoute = routeQuery.isPlaceholderData ? undefined : routeQuery.data;
  const displayRoute = currentRoute ?? (routeQuery.isPlaceholderData ? routeQuery.data : undefined);
  const routeFailed = !routeLoading && routeQuery.isError;
  // A failed request (network, a 422 for a missing pin handled elsewhere, a 500)
  // is explained on the card the same way a server-side fallback is.
  const routeErrorReason = routeFailed
    ? `request_failed: ${routeQuery.error instanceof Error ? routeQuery.error.message : "the route request failed"}`
    : null;

  // A new line, crane or tab starts from the server's recommended option.
  useEffect(() => {
    setSelectedRouteId(null);
  }, [lineId, selectedCraneId, mode]);

  const selectedRoute = useMemo(() => {
    if (!currentRoute) return undefined;
    return (
      currentRoute.routes.find((option) => option.id === selectedRouteId) ??
      currentRoute.routes.find((option) => option.isPrimary) ??
      currentRoute.routes[0]
    );
  }, [currentRoute, selectedRouteId]);

  // Default to the primary option as soon as the response arrives.
  useEffect(() => {
    if (!currentRoute || currentRoute.routes.length === 0) return;
    if (selectedRouteId && currentRoute.routes.some((option) => option.id === selectedRouteId)) {
      return;
    }
    const primary =
      currentRoute.routes.find((option) => option.isPrimary) ?? currentRoute.routes[0];
    if (primary) setSelectedRouteId(primary.id);
  }, [currentRoute, selectedRouteId]);

  // "No pin" is reported only after the server could not place the name
  // either; a missing pin alone no longer blocks the route.
  const routeMissing: "site" | "crane" | null =
    !lineId || !routeQuery.isError
      ? null
      : !sitePoint
        ? "site"
        : !craneHasPin
          ? "crane"
          : null;

  /**
   * The card's route block.
   *
   * Until the server answers, the crane's list distance is shown, clearly marked
   * approximate. A failed request falls back to a labelled straight line — never
   * to an unlabelled one — and a missing pin is its own message. The alternatives
   * are the server's options, formatted here only for display.
   */
  const routeSummary = useMemo<RouteSummary | null>(() => {
    if (!lineId || !selectedCrane) return null;
    const siteLabel = recommendations?.site.shipToCity ?? "Job site";
    const craneLabel = selectedCrane.serialRegistrationNo;

    if (routeMissing) {
      return {
        craneId: selectedCrane.craneId,
        distanceLabel: "No route",
        methodLabel: "no pin",
        fallback: false,
        loading: false,
        siteLabel,
        craneLabel,
      };
    }

    if (currentRoute && selectedRoute) {
      const fallback = currentRoute.method === "straight_line";
      const approximate = fallback || currentRoute.approximate;
      const alternatives = currentRoute.routes.map((option) => ({
        id: option.id,
        selected: option.id === selectedRoute.id,
        label: [option.via ? `via ${option.via}` : null, formatDriveTime(option.durationMin), formatKm(option.km)]
          .filter(Boolean)
          .join(" · "),
      }));
      return {
        craneId: selectedCrane.craneId,
        distanceLabel: approximate
          ? `≈${formatKm(selectedRoute.km)}`
          : formatRouteDistance(selectedRoute.km, selectedRoute.durationMin),
        methodLabel: approximate ? "approx." : "road",
        fallback,
        estimatedPin: Boolean(currentRoute.destinationEstimated || currentRoute.originEstimated),
        fallbackReason: fallback ? (currentRoute.reason ?? null) : null,
        loading: routeLoading,
        siteLabel: currentRoute.siteLabel || siteLabel,
        craneLabel: currentRoute.craneLabel || craneLabel,
        via: selectedRoute.via,
        alternatives,
        onSelectRoute: (routeId) => setSelectedRouteId(routeId),
      };
    }

    const listKm = selectedCrane.distanceKm;
    return {
      craneId: selectedCrane.craneId,
      distanceLabel:
        listKm !== null
          ? `${selectedCrane.distanceApproximate ? "≈" : ""}${formatKm(listKm)}`
          : routeFailed
            ? "Road route unavailable"
            : "Distance unavailable",
      methodLabel:
        routeFailed ||
        selectedCrane.distanceApproximate ||
        selectedCrane.distanceMethod !== "road"
          ? "approx."
          : "road",
      fallback: routeFailed,
      fallbackReason: routeErrorReason,
      loading: routeLoading,
      siteLabel,
      craneLabel,
      onSelectRoute: (routeId) => setSelectedRouteId(routeId),
    };
  }, [
    lineId,
    selectedCrane,
    recommendations,
    routeMissing,
    currentRoute,
    selectedRoute,
    routeLoading,
    routeFailed,
    routeErrorReason,
  ]);

  /**
   * Two or more ticked cranes: draw a road from the job site to each, so the
   * person sees every mobilisation they are about to send an RFQ for. These
   * share the single-route cache key, so a crane already clicked costs nothing.
   */
  // A ticked crane with no stored pin counts too: its end of the road is placed
  // by the server, as it is for a single click, once its route has loaded.
  const checkedCranes = useMemo(
    () => cranes.filter((crane) => checkedIds.has(crane.craneId)),
    [cranes, checkedIds],
  );
  const multiActive = Boolean(lineId && checkedCranes.length >= 2);
  const multiQueries = useQueries({
    queries: checkedCranes.map((crane) => ({
      queryKey: ["discovery", "route", lineId, crane.craneId],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        getLineRoute(lineId as string, crane.craneId, signal),
      enabled: multiActive,
      staleTime: 10 * 60_000,
      retry: false,
    })),
  });
  // A site with no stored pin starts where the server placed it, as for a single route.
  const multiSite = useMemo(() => {
    if (sitePoint) return sitePoint;
    for (const query of multiQueries) {
      const origin = query.data?.origin;
      if (origin) return { latitude: origin.lat, longitude: origin.lng };
    }
    return null;
  }, [sitePoint, multiQueries]);
  const multiRoutes = useMemo<GoogleMapMultiRoute[] | null>(() => {
    if (!multiActive || !multiSite) return null;
    const placed: GoogleMapMultiRoute[] = [];
    checkedCranes.forEach((crane, index) => {
      const query = multiQueries[index];
      const pinLat = Number(crane.latitude ?? NaN);
      const pinLng = Number(crane.longitude ?? NaN);
      const end =
        Number.isFinite(pinLat) && Number.isFinite(pinLng)
          ? { lat: pinLat, lng: pinLng }
          : (query?.data?.destination ?? null);
      // Nothing to draw yet for a crane whose end is not known.
      if (!end) return;
      placed.push({
        craneId: crane.craneId,
        label: crane.serialRegistrationNo,
        lat: end.lat,
        lng: end.lng,
        fallbackKm: crane.distanceKm ?? null,
        route: query?.data ?? null,
        loading: query?.isFetching ?? false,
        failed: query?.isError ?? false,
      });
    });
    return placed;
  }, [multiActive, multiSite, checkedCranes, multiQueries]);

  const mapRoute = useMemo<GoogleMapRoute | null>(() => {
    if (multiActive) return null;
    if (!lineId || !selectedCrane) return null;
    const active = displayRoute;
    // A site with no stored pin starts where the server placed it.
    const siteEnd = sitePoint
      ? { lat: sitePoint.latitude, lng: sitePoint.longitude }
      : (active?.origin ?? null);
    if (!siteEnd) return null;
    // A crane with no stored pin is drawn at the point the server looked up
    // from its location text; with neither there is nothing to draw.
    const craneEnd = craneHasPin
      ? { lat: Number(selectedCrane.latitude), lng: Number(selectedCrane.longitude) }
      : (active?.destination ?? null);
    if (!craneEnd) return null;
    // A failed request still gets a labelled dashed line, using the list
    // distance the server already returned. The client never measures.
    const failedOption =
      !active && routeFailed
        ? [
            {
              id: "r0",
              isPrimary: true,
              km: selectedCrane.distanceKm ?? 0,
              durationMin: null,
              via: null,
              encodedPolyline: null,
            },
          ]
        : [];
    const routes = active?.routes ?? failedOption;
    const selectedId =
      selectedRoute?.id ??
      routes.find((option) => option.isPrimary)?.id ??
      routes[0]?.id ??
      "r0";

    return {
      from: {
        lat: siteEnd.lat,
        lng: siteEnd.lng,
        label: recommendations?.site.shipToCity ?? "Job site",
      },
      to: {
        lat: craneEnd.lat,
        lng: craneEnd.lng,
        label: selectedCrane.serialRegistrationNo,
        craneId: selectedCrane.craneId,
      },
      routes,
      selectedRouteId: selectedId,
      onSelectRoute: (routeId) => setSelectedRouteId(routeId),
      // A straight line is drawn only when the API says so or the request
      // failed; a pending route draws pins and waits for the road.
      fallback: active ? active.method === "straight_line" : routeFailed,
      loading: routeLoading,
    };
  }, [
    lineId,
    selectedCrane,
    sitePoint,
    craneHasPin,
    recommendations,
    displayRoute,
    selectedRoute,
    routeFailed,
    routeLoading,
    multiActive,
  ]);

  // Picking an enquiry never picks a crane: a crane is selected only when the
  // person clicks one in the list or on the map.

  // Esc closes the line sheet, then clears the crane. An open dialog owns its
  // own Escape handling, so it is left alone.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (lineSheetOpen) {
        setLineSheetOpen(false);
        return;
      }
      if (document.querySelector('[aria-modal="true"]')) return;
      if (selectedCraneId) {
        setSelectedCraneId(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [lineSheetOpen, selectedCraneId]);

  const readyNow = cranes.filter((crane) => crane.currentStatus === "AVAILABLE").length;
  const halfWindow = Boolean(filters.availableFrom) !== Boolean(filters.availableTo);
  const siteMissing = committed.siteLocation.trim() !== "" && data?.site === null;

  const clearAll = () => {
    setFilters(EMPTY_FILTERS);
    setCommitted(EMPTY_FILTERS);
    setSelectedCraneId(null);
  };

  const selectFromMap = (craneId: string | null) => {
    setSelectedCraneId(craneId);
    if (craneId) {
      document.getElementById(`crane-row-${craneId}`)?.scrollIntoView({ block: "nearest" });
    }
  };

  if (!user) return null;

  const displayName =
    user.vendorName ?? user.fullName?.split(" ")[0] ?? user.email.split("@")[0] ?? "there";

  const toggleChecked = (craneId: string) =>
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (next.has(craneId)) next.delete(craneId);
      else next.add(craneId);
      return next;
    });

  const pickLine = (nextLineId: string) => {
    setLineId(nextLineId);
    setMode("technical");
    setSelectedCraneId(null);
  };

  const clearLine = () => {
    setFilters((prev) => (prev.siteLocation ? { ...prev, siteLocation: "" } : prev));
    setLineId(null);
    setMode("technical");
    setSelectedCraneId(null);
  };

  // Ticks survive a mode change: the panel only counts ticks still on the list.
  const changeMode = (nextMode: RecommendationMode) => {
    setMode(nextMode);
    setSelectedCraneId(null);
  };

  // ------------------------------------------------------------- drag sheet
  const sheetTransition = sheetDragging || reduceMotion ? "none" : "height 180ms ease";

  const onSheetPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    const sheet = sheetRef.current;
    if (!sheet) return;
    dragRef.current = {
      pointerId: event.pointerId,
      startY: event.clientY,
      startPct: sheetPct,
      viewport: window.innerHeight,
    };
    setSheetDragging(true);
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const onSheetPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const deltaPct = ((drag.startY - event.clientY) / drag.viewport) * 100;
    setSheetPct(Math.min(88, Math.max(26, drag.startPct + deltaPct)));
  };

  const onSheetPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    dragRef.current = null;
    setSheetDragging(false);
    setSheetPct((value) => (value < 39 ? 38 : value < 70 ? 55 : 88));
    event.currentTarget.releasePointerCapture?.(event.pointerId);
  };

  const linePanelProps = {
    lineId,
    lines: raisable.data?.lines,
    isPending: raisable.isPending,
    error: (raisable.error as Error | null) ?? null,
    greeting: greeting(),
    displayName,
    theme,
    onToggleTheme: toggleTheme,
    onPickLine: pickLine,
    onClear: clearLine,
    onRetry: () => void raisable.refetch(),
  };

  const lineFilterCount = lineFilterActive(filters);
  const clearLineFilters = () =>
    setFilters((prev) => ({
      ...EMPTY_FILTERS,
      // Keep what the enquiry itself owns: the pinned site and the From box.
      siteLocation: prev.siteLocation,
      location: prev.location,
    }));

  const recommendationPanel = (
    <RecommendationPanel
      lineId={lineId as string}
      line={selectedLine}
      mode={mode}
      distanceSort={distanceSort}
      onDistanceSortChange={setDistanceSort}
      recommendations={recommendations}
      isPending={recommendationQuery.isPending}
      isError={recommendationQuery.isError}
      error={(recommendationQuery.error as Error | null) ?? null}
      route={routeSummary}
      selectedCraneId={selectedCraneId}
      fromText={filters.location}
      searchText={searchText}
      onSearchChange={setSearchText}
      onFromChange={(value) => set("location", value)}
      onSelect={setSelectedCraneId}
      checkedIds={checkedIds}
      onToggleChecked={toggleChecked}
      onSetChecked={(ids) => setCheckedIds(() => new Set(ids))}
      onModeChange={changeMode}
      extraFilter={(crane) => matchesLineFilters(crane, filters)}
      extraFilterActive={lineFilterCount}
      onClearFilters={clearLineFilters}
      onClear={clearLine}
      onRetry={() => void recommendationQuery.refetch()}
      showHeader={false}
    />
  );

  /* One row of dropdowns instead of selects, chips and a side drawer: every
     filter is a button that says its current value, so the row reads as a
     sentence and the list keeps the height. Once a line is selected the server
     has already fixed the crane type and restricted the list to AVAILABLE
     cranes, so Type and Status give way to the sort. */
  const craneTypeOptions = (facets.data?.craneTypes ?? []).map((type) => ({
    value: type.code,
    label: type.name,
  }));
  const typeLabel = craneTypeOptions.find((type) => type.value === filters.craneType)?.label;
  const statusOption = STATUS_OPTIONS.find((option) => option.value === filters.availability);
  const sortOption = DISTANCE_SORT_OPTIONS.find((option) => option.value === distanceSort);
  const liveMoreCount = countMore(filters);
  const anyFilter = lineId
    ? lineFilterCount || filters.location.trim() !== ""
    : Boolean(
        filters.craneType || filters.capacityT || filters.availability || liveMoreCount > 0,
      );
  const clearFilters = () => {
    if (lineId) {
      clearLineFilters();
      set("location", "");
    } else {
      clearAll();
    }
  };

  const filterRow = (
    <div className="flex min-w-0 items-center gap-1.5">
      {!lineId ? (
        <Dropdown
          label="Crane type"
          buttonClassName={filterButtonClass(Boolean(filters.craneType))}
          minWidth={240}
          trigger={<FilterTriggerText text={typeLabel ?? "Type"} />}
        >
          {(close) => (
            <OptionList
              options={[{ value: "", label: "Any crane type" }, ...craneTypeOptions]}
              value={filters.craneType}
              onPick={(value) => {
                set("craneType", value);
                close();
              }}
            />
          )}
        </Dropdown>
      ) : null}

      <Dropdown
        label="Minimum capacity"
        buttonClassName={filterButtonClass(Boolean(filters.capacityT))}
        minWidth={180}
        trigger={
          <FilterTriggerText text={filters.capacityT ? `≥ ${filters.capacityT} t` : "Capacity"} />
        }
      >
        {(close) => (
          <OptionList
            options={[
              { value: "", label: "Any capacity" },
              ...capacityOptions(filters.capacityT).map((option) => ({
                ...option,
                label: `≥ ${option.label}`,
              })),
            ]}
            value={filters.capacityT}
            onPick={(value) => {
              set("capacityT", value);
              close();
            }}
          />
        )}
      </Dropdown>

      {!lineId ? (
        <Dropdown
          label="Status"
          buttonClassName={filterButtonClass(Boolean(filters.availability))}
          minWidth={200}
          trigger={
            <>
              {statusOption?.fill ? (
                <span
                  aria-hidden
                  className="size-2 shrink-0 rounded-full"
                  style={{ backgroundColor: statusOption.fill }}
                />
              ) : null}
              <FilterTriggerText text={filters.availability ? (statusOption?.label ?? "Status") : "Status"} />
            </>
          }
        >
          {(close) => (
            <OptionList
              options={STATUS_OPTIONS}
              value={filters.availability}
              onPick={(value) => {
                set("availability", value as FilterState["availability"]);
                close();
              }}
            />
          )}
        </Dropdown>
      ) : (
        <Dropdown
          label="Sort"
          buttonClassName={filterButtonClass(false)}
          minWidth={200}
          trigger={<FilterTriggerText text={sortOption?.label ?? "Sort"} />}
        >
          {(close) => (
            <OptionList
              options={DISTANCE_SORT_OPTIONS.map((option) => ({
                value: option.value,
                label: `${option.label}${option.suffix ? ` ${option.suffix}` : ""}`,
                hint: option.hint,
              }))}
              value={distanceSort}
              onPick={(value) => {
                setDistanceSort(value as DistanceSort);
                close();
              }}
            />
          )}
        </Dropdown>
      )}

      <Dropdown
        label="More filters"
        buttonClassName={filterButtonClass(liveMoreCount > 0)}
        minWidth={320}
        align="end"
        trigger={
          <>
            <SlidersHorizontal className="size-3.5 shrink-0" aria-hidden />
            <span>More</span>
            {liveMoreCount > 0 ? (
              <span className="rounded-full bg-accent-500 px-1.5 text-[12px] leading-[18px] font-semibold text-[#fff] tabular-nums">
                {liveMoreCount}
              </span>
            ) : null}
          </>
        }
      >
        {(close) => (
          <MoreFilterFields
            filters={filters}
            set={set}
            halfWindow={halfWindow}
            locationHint={
              lineId
                ? "Only recommended cranes located here are listed."
                : "Lists cranes in and near this place, nearest first."
            }
            onDone={close}
          />
        )}
      </Dropdown>

      {anyFilter ? (
        <button
          type="button"
          onClick={clearFilters}
          className="ml-auto shrink-0 rounded-md px-1.5 py-1 text-[13px] font-medium text-neutral-400 transition-colors hover:text-white"
        >
          Clear
        </button>
      ) : null}
    </div>
  );

  /* Browse mode: a one-line count above the crane list. */
  const browseRail = (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-ink-800 px-4 py-2">
        <p className="text-[14px] text-neutral-400" aria-live="polite">
          <span className="font-semibold text-white tabular-nums">
            {data?.totalMatched ?? 0}
          </span>{" "}
          crane{(data?.totalMatched ?? 0) === 1 ? "" : "s"}
          <span className="mx-1.5 text-ink-700">·</span>
          <span className="font-semibold text-accent-400 tabular-nums">{readyNow}</span> ready now
        </p>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {results.isError ? (
          <div className="m-3 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2.5 text-[15px] text-red-700">
            <p className="font-medium">Could not run that search</p>
            <p className="mt-0.5 text-red-700/80">{(results.error as Error).message}</p>
            <button
              type="button"
              onClick={() => void results.refetch()}
              className="mt-2 rounded-md border border-red-400/40 px-2 py-1 text-[14px] font-medium text-red-700 hover:bg-red-500/10"
            >
              Try again
            </button>
          </div>
        ) : null}

        {siteMissing ? (
          <p className="mx-3 mt-3 rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-[14px] text-amber-700">
            The "To" location was not found, so the list is not distance-sorted. Try a nearby town.
          </p>
        ) : null}

        {results.isPending && !data ? (
          <SkeletonRows />
        ) : !data || cranes.length === 0 ? (
          <div className="px-5 py-16 text-center">
            <p className="text-sm font-medium text-neutral-200">No cranes match your filters</p>
            <p className="mt-1 text-xs text-neutral-500">
              Widen the capacity, clear the filters, then try again.
            </p>
            <button
              type="button"
              onClick={clearAll}
              className="mt-4 rounded-lg border border-ink-700 px-3 py-2 text-xs font-medium text-neutral-300 transition-colors hover:bg-ink-850 hover:text-white"
            >
              Clear filters
            </button>
          </div>
        ) : (
          <ul>
            {cranes.map((crane) => (
              <CraneRow
                key={crane.craneId}
                crane={crane}
                selected={crane.craneId === highlightedCraneId}
                onSelect={setSelectedCraneId}
              />
            ))}
          </ul>
        )}
      </div>
    </div>
  );

  const leftRail = lineId ? recommendationPanel : browseRail;

  const craneCard = selectedCrane && !lineId ? (
    <RouteCard
      crane={selectedCrane}
      route={lineId ? routeSummary : undefined}
      routeMissing={lineId ? routeMissing : undefined}
      docked
      onClose={() => setSelectedCraneId(null)}
    />
  ) : null;

  /* The phone summary strip: the same card, minus the artwork and the facts the
     list already showed, so the sheet can stay short while the route is read. */
  const mobileCraneCard = selectedCrane && !lineId ? (
    <RouteCard
      crane={selectedCrane}
      route={lineId ? routeSummary : undefined}
      routeMissing={lineId ? routeMissing : undefined}
      compact
      onClose={() => setSelectedCraneId(null)}
    />
  ) : null;

  const map = (
    <GoogleCraneMap
      key={theme}
      theme={theme}
      className="h-full w-full"
      cranes={cranes}
      site={multiActive ? multiSite : sitePoint}
      siteLabel={lineId ? (recommendations?.site.shipToCity ?? null) : null}
      selectedCraneId={highlightedCraneId}
      route={mapRoute}
      multiRoutes={multiRoutes}
      hideStatusLegend={Boolean(lineId)}
      onSelect={selectFromMap}
    />
  );

  return (
    <div className={cn("isolate -mx-4 -my-6 flex h-[calc(100dvh-var(--app-header-h))] flex-col overflow-hidden bg-ink-950 text-neutral-200 sm:-mx-8 sm:-my-8 lg:-mx-10", theme === "light" ? "theme-light" : "theme-dark")}>
      <h1 className="sr-only">Find cranes</h1>
      <div className="shrink-0 px-4 pt-1">
        <PageBackButton className="text-slate-400 hover:text-white" />
      </div>
      {isDesktop ? (
      <div className="flex min-h-0 flex-1 gap-3 px-4 pt-1 pb-4">
        {/* Two panes: the list at two fifths, the map at three. The enquiry is
            a dropdown at the top of the list rather than a panel of its own, so
            the map gets the width a third column used to take. */}
        <aside className="flex min-h-0 w-[40%] min-w-[400px] shrink-0 flex-col overflow-hidden rounded-2xl border border-ink-800 bg-ink-900 shadow-sm">
          <div className="shrink-0 space-y-2.5 border-b border-ink-800 p-3">
            <div className="flex items-center gap-1.5">
              <Dropdown
                label="Enquiry line"
                className="min-w-0 flex-1"
                buttonClassName="flex w-full min-w-0 items-center gap-2.5 rounded-xl border border-ink-700 bg-ink-850 px-3 py-2 text-left transition-[border-color,scale] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] hover:border-neutral-500 active:scale-[0.99] aria-expanded:border-neutral-500"
                matchWidth
                minWidth={360}
                height={560}
                trigger={
                  <>
                    <MapPin className="size-4 shrink-0 text-accent-400" aria-hidden />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[15px] leading-tight font-semibold text-white">
                        {selectedLine ? lineReference(selectedLine) : "Browse all cranes"}
                      </span>
                      <span
                        className="mt-0.5 block truncate text-[13px] text-neutral-400"
                        title={selectedLine ? lineFacts(selectedLine) : undefined}
                      >
                        {selectedLine
                          ? lineFacts(selectedLine)
                          : "Pick an enquiry line to see its best-fit cranes"}
                      </span>
                    </span>
                    <ChevronDown className="size-4 shrink-0 text-neutral-500" aria-hidden />
                  </>
                }
              >
                {(close) => (
                  <LinePanel
                    {...linePanelProps}
                    variant="picker"
                    onToggleCollapsed={close}
                    onPicked={close}
                  />
                )}
              </Dropdown>
              {lineId ? (
                <button
                  type="button"
                  onClick={clearLine}
                  aria-label="Clear enquiry line and browse all cranes"
                  title="Browse all cranes"
                  className="flex size-8 shrink-0 items-center justify-center rounded-lg text-neutral-400 transition-[background-color,color,scale] duration-150 hover:bg-ink-850 hover:text-white active:scale-[0.97]"
                >
                  <X className="size-4" aria-hidden />
                </button>
              ) : null}
            </div>
            {filterRow}
          </div>
          <div className="min-h-0 flex-1">{leftRail}</div>
        </aside>

        <main className="relative min-h-0 min-w-0 flex-1 overflow-hidden rounded-2xl border border-ink-800">
          {map}
          {craneCard ? (
            <div className="pointer-events-none absolute bottom-8 left-4 z-[900] w-[340px] max-w-[calc(100%-2rem)]">
              {craneCard}
            </div>
          ) : null}
        </main>
      </div>
      ) : (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex shrink-0 items-center gap-2 border-b border-ink-800 bg-ink-900 px-3 py-2">
          <button
            type="button"
            onClick={() => setLineSheetOpen(true)}
            aria-haspopup="dialog"
            className="flex min-w-0 flex-1 items-center gap-2 rounded-lg border border-ink-800 bg-ink-850 px-2.5 py-1.5 text-left"
          >
            <MapPin className="size-3.5 shrink-0 text-accent-400" aria-hidden />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[15px] font-medium text-neutral-100">
                {selectedLine ? lineReference(selectedLine) : "Browse all cranes"}
              </span>
              <span className="block truncate text-[13px] text-neutral-500">
                {selectedLine ? lineFacts(selectedLine) : "Pick an enquiry line"}
              </span>
            </span>
            <ChevronDown className="size-4 shrink-0 text-neutral-500" aria-hidden />
          </button>
          {lineId ? (
            <button
              type="button"
              onClick={clearLine}
              aria-label="Clear enquiry line"
              className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-ink-800 text-neutral-400 transition-colors hover:bg-ink-850 hover:text-white"
            >
              <X className="size-4" aria-hidden />
            </button>
          ) : null}
        </div>

        <main className="relative min-h-0 flex-1">{map}</main>

        <div
          ref={sheetRef}
          className="relative z-[850] flex shrink-0 flex-col overflow-hidden rounded-t-2xl border-t border-ink-800 bg-ink-900 shadow-[0_-12px_30px_rgba(0,0,0,0.2)]"
          style={{ height: `${sheetPct}%`, transition: sheetTransition }}
        >
          <div
            onPointerDown={onSheetPointerDown}
            onPointerMove={onSheetPointerMove}
            onPointerUp={onSheetPointerUp}
            onPointerCancel={onSheetPointerUp}
            role="separator"
            aria-label="Drag the crane list"
            aria-orientation="horizontal"
            className="flex shrink-0 cursor-grab touch-none justify-center py-2 active:cursor-grabbing"
          >
            <span className="h-1 w-10 rounded-full bg-ink-700" aria-hidden />
          </div>

          {mobileCraneCard ? (
            <div className="max-h-[46%] shrink-0 overflow-y-auto border-b border-ink-800 px-2.5 pb-2.5">
              {mobileCraneCard}
            </div>
          ) : null}

          <div className="shrink-0 border-b border-ink-800 px-3 pb-2">{filterRow}</div>

          <div className="min-h-0 flex-1 overflow-y-auto">
            {leftRail}
          </div>
        </div>
      </div>
      )}

      {/* The line picker as a sheet on screens without room for the dropdown. */}
      {lineSheetOpen && !isDesktop ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Pick an enquiry line"
          className="fixed inset-0 z-[1000] flex items-end bg-black/60 xl:hidden"
          onClick={() => setLineSheetOpen(false)}
        >
          <div
            className="h-[85dvh] w-full overflow-hidden rounded-t-2xl border-t border-ink-800 bg-ink-900"
            onClick={(event) => event.stopPropagation()}
          >
            <LinePanel
              {...linePanelProps}
              onToggleCollapsed={() => setLineSheetOpen(false)}
              onPicked={() => setLineSheetOpen(false)}
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}

/* ------------------------------------------------------------------ pieces */

const STATUS_OPTIONS: Array<{ value: string; label: string; fill?: string }> = [
  { value: "", label: "Any status" },
  { value: "AVAILABLE", label: "Available", fill: craneFill("AVAILABLE") },
  { value: "RESERVED", label: "Reserved", fill: craneFill("RESERVED") },
  { value: "UNDER_MAINTENANCE", label: "Maintenance", fill: craneFill("UNDER_MAINTENANCE") },
];

/** `Crawler · 300 t · Pune · 12 Jan · 3 months` — the line's ask, on one line. */
function lineFacts(line: RaisableLine): string {
  return [
    line.craneTypeName ?? line.craneTypeCode ?? "Crane type not set",
    capacityText(line),
    line.shipToCity,
    startText(line),
    durationText(line),
  ]
    .filter(Boolean)
    .join(" · ");
}

/** A filter button: quiet when unset, tinted once it narrows the list. */
function filterButtonClass(active: boolean): string {
  return cn(
    "flex h-8 min-w-0 shrink items-center gap-1.5 rounded-lg border px-2.5 text-[14px] font-medium",
    "transition-[background-color,border-color,color,scale] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97]",
    active
      ? "border-accent-500/50 bg-accent-500/10 text-accent-400"
      : "border-ink-700 text-neutral-300 hover:bg-ink-850 hover:text-white aria-expanded:bg-ink-850 aria-expanded:text-white",
  );
}

function FilterTriggerText({ text }: { text: string }) {
  return (
    <>
      <span className="max-w-[9rem] truncate">{text}</span>
      <ChevronDown className="size-3.5 shrink-0 opacity-60" aria-hidden />
    </>
  );
}

/**
 * A button with a panel under it.
 *
 * The panel is `fixed` and placed from the button's rect, so neither the
 * rounded list pane nor the phone sheet (both `overflow-hidden`) can clip it.
 * It grows from the edge it is anchored to — a quick 150ms ease-out from 97% —
 * and closes instantly: the person has already moved on. Escape closes it and
 * returns focus to the button before the page's own Escape (clear the crane)
 * can run.
 */
function Dropdown({
  label,
  trigger,
  buttonClassName,
  className,
  align = "start",
  minWidth = 220,
  matchWidth = false,
  height,
  children,
}: {
  label: string;
  trigger: React.ReactNode;
  buttonClassName: string;
  className?: string;
  align?: "start" | "end";
  minWidth?: number;
  matchWidth?: boolean;
  /** A fixed panel height, for content that scrolls inside itself. */
  height?: number;
  children: (close: () => void) => React.ReactNode;
}) {
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const panelId = useId();
  const [box, setBox] = useState<{
    top: number;
    left: number;
    width: number;
    maxHeight: number;
  } | null>(null);
  const open = box !== null;

  const close = useCallback((refocus = false) => {
    setBox(null);
    if (refocus) buttonRef.current?.focus();
  }, []);

  const toggle = () => {
    if (open) {
      close();
      return;
    }
    const button = buttonRef.current;
    if (!button) return;
    const rect = button.getBoundingClientRect();
    const width = Math.min(
      Math.max(minWidth, matchWidth ? rect.width : 0),
      window.innerWidth - 16,
    );
    const left = align === "end" ? rect.right - width : rect.left;
    const top = rect.bottom + 6;
    setBox({
      top,
      left: Math.max(8, Math.min(left, window.innerWidth - width - 8)),
      width,
      maxHeight: window.innerHeight - top - 12,
    });
  };

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (panelRef.current?.contains(target) || buttonRef.current?.contains(target)) return;
      close();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      close(true);
    };
    // Only a width change moves the button. A phone's on-screen keyboard
    // changes the height, and must not shut the panel being typed into.
    const openWidth = window.innerWidth;
    const onResize = () => {
      if (window.innerWidth !== openWidth) close();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("resize", onResize);
    };
  }, [open, close]);

  return (
    <div className={cn("min-w-0", className)}>
      <button
        ref={buttonRef}
        type="button"
        onClick={toggle}
        aria-label={label}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        className={buttonClassName}
      >
        {trigger}
      </button>
      {box ? (
        <div
          ref={panelRef}
          id={panelId}
          role="dialog"
          aria-label={label}
          className="fixed z-[1000] flex flex-col overflow-hidden rounded-xl border border-ink-700 bg-ink-900 shadow-[0_16px_40px_rgba(0,0,0,0.28)] transition-[opacity,scale] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] starting:scale-[0.97] starting:opacity-0 motion-reduce:transition-none"
          style={{
            top: box.top,
            left: box.left,
            width: box.width,
            maxHeight: box.maxHeight,
            height: height ? Math.min(height, box.maxHeight) : undefined,
            transformOrigin: align === "end" ? "top right" : "top left",
          }}
        >
          {children(() => close(true))}
        </div>
      ) : null}
    </div>
  );
}

/** Single choice: one row per option, a tick on the current one. */
function OptionList({
  options,
  value,
  onPick,
}: {
  options: ReadonlyArray<{ value: string; label: string; hint?: string; fill?: string }>;
  value: string;
  onPick: (value: string) => void;
}) {
  return (
    <ul className="min-h-0 overflow-y-auto p-1">
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <li key={option.value || "any"}>
            <button
              type="button"
              onClick={() => onPick(option.value)}
              aria-pressed={selected}
              className={cn(
                "flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[14px] transition-colors",
                selected ? "bg-ink-850 font-medium text-white" : "text-neutral-300 hover:bg-ink-850 hover:text-white",
              )}
            >
              {option.fill ? (
                <span
                  aria-hidden
                  className="size-2 shrink-0 rounded-full"
                  style={{ backgroundColor: option.fill }}
                />
              ) : null}
              <span className="min-w-0 flex-1">
                <span className="block truncate">{option.label}</span>
                {option.hint ? (
                  <span className="mt-0.5 block text-[12px] font-normal text-neutral-500">{option.hint}</span>
                ) : null}
              </span>
              {selected ? <Check className="size-3.5 shrink-0 text-accent-400" aria-hidden /> : null}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** The less-used filters, in the "More" panel. Every field applies as typed. */
function MoreFilterFields({
  filters,
  set,
  halfWindow,
  locationHint,
  onDone,
}: {
  filters: FilterState;
  set: <K extends keyof FilterState>(key: K, value: FilterState[K]) => void;
  halfWindow: boolean;
  locationHint: string;
  onDone: () => void;
}) {
  return (
    <>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
        <Field label="Crane location" htmlFor="more-crane-location" hint={locationHint}>
          <TextInput
            id="more-crane-location"
            value={filters.location}
            onChange={(value) => set("location", value)}
            placeholder="e.g. Pune"
          />
        </Field>

        <div>
          <div className="grid grid-cols-2 gap-2">
            <Field label="Free from" htmlFor="more-from">
              <TextInput
                id="more-from"
                type="date"
                value={filters.availableFrom}
                onChange={(value) => set("availableFrom", value)}
              />
            </Field>
            <Field label="Free to" htmlFor="more-to">
              <TextInput
                id="more-to"
                type="date"
                value={filters.availableTo}
                onChange={(value) => set("availableTo", value)}
              />
            </Field>
          </div>
          <p className="mt-1.5 text-[13px] text-neutral-500">
            {halfWindow
              ? "Set both dates — one date has no period to test a booking against."
              : "A crane must be free for the whole window, not only on the first day."}
          </p>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <Field label="YOM from" htmlFor="more-yom-from">
            <TextInput
              id="more-yom-from"
              value={filters.yomFrom}
              onChange={(value) => set("yomFrom", value)}
              inputMode="numeric"
              placeholder="2010"
            />
          </Field>
          <Field label="YOM to" htmlFor="more-yom-to">
            <TextInput
              id="more-yom-to"
              value={filters.yomTo}
              onChange={(value) => set("yomTo", value)}
              inputMode="numeric"
              placeholder="2024"
            />
          </Field>
        </div>

        <Field label="Vendor name" htmlFor="more-vendor">
          <TextInput
            id="more-vendor"
            value={filters.vendorName}
            onChange={(value) => set("vendorName", value)}
            placeholder="e.g. Sharma"
          />
        </Field>
      </div>

      <div className="shrink-0 border-t border-ink-800 p-3">
        <button
          type="button"
          onClick={onDone}
          className="w-full rounded-lg bg-accent-500 px-3 py-2 text-[14px] font-semibold text-[#fff] transition-[background-color,scale] duration-150 hover:bg-accent-600 active:scale-[0.97]"
        >
          Done
        </button>
      </div>
    </>
  );
}

/**
 * One crane in the list.
 *
 * Three lines and a capacity badge: the badge is the thing being compared, so it
 * gets the largest type on the row. The selected row is lifted a shade and
 * carries a red left edge, and it is a button because clicking it selects —
 * there is no second action hidden on the row.
 */
function CraneRow({
  crane,
  selected,
  onSelect,
}: {
  crane: DiscoveryCrane;
  selected: boolean;
  onSelect: (craneId: string) => void;
}) {
  return (
    <li id={`crane-row-${crane.craneId}`}>
      <button
        type="button"
        onClick={() => onSelect(crane.craneId)}
        aria-pressed={selected}
        className={cn(
          "flex w-full items-center gap-3 border-b border-l-[3px] border-ink-800/70 px-4 py-3 text-left transition-colors",
          selected
            ? "border-l-accent-500 bg-ink-850"
            : "border-l-transparent hover:bg-ink-850/50",
        )}
      >
        <span
          className={cn(
            "flex size-[54px] shrink-0 flex-col items-center justify-center rounded-xl border",
            selected
              ? "border-white bg-white text-ink-950"
              : "border-ink-700 bg-ink-850 text-white",
          )}
        >
          <span className="text-[17px] leading-none font-semibold tabular-nums">
            {Math.round(crane.capacityT)}
          </span>
          <span
            className={cn(
              "mt-1 text-[12px] font-semibold tracking-[0.16em]",
              selected ? "text-neutral-500" : "text-neutral-500",
            )}
          >
            TON
          </span>
        </span>

        <span className="min-w-0 flex-1">
          <span className="block truncate text-[16px] font-semibold text-neutral-100">
            {crane.serialRegistrationNo}
          </span>
          <span className="mt-0.5 block truncate text-[14px] text-neutral-400">
            {crane.typeOfCraneName} · {crane.currentLocation}
          </span>
          <span className="mt-0.5 block truncate text-[13px] text-neutral-500">
            {crane.vendorName}
          </span>
        </span>

        <span className="flex shrink-0 items-center gap-1.5 text-[14px] text-neutral-400">
          <span
            aria-hidden
            className="size-1.5 rounded-full"
            style={{ backgroundColor: craneFill(crane.currentStatus) }}
          />
          {craneStatusLabel(crane.currentStatus)}
        </span>
      </button>
    </li>
  );
}

function SkeletonRows() {
  return (
    <ul aria-hidden className="animate-pulse">
      {Array.from({ length: 6 }, (_, index) => (
        <li
          key={index}
          className="flex items-center gap-3 border-b border-ink-800/70 px-4 py-3"
        >
          <span className="size-[54px] shrink-0 rounded-xl bg-ink-800" />
          <span className="min-w-0 flex-1 space-y-2">
            <span className="block h-2.5 w-2/3 rounded bg-ink-800" />
            <span className="block h-2 w-1/2 rounded bg-ink-800/80" />
            <span className="block h-2 w-1/3 rounded bg-ink-800/60" />
          </span>
          <span className="h-2 w-14 shrink-0 rounded bg-ink-800" />
        </li>
      ))}
    </ul>
  );
}
