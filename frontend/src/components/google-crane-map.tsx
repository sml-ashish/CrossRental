import { useEffect, useMemo, useRef, useState } from "react";
import { MarkerClusterer, type Renderer } from "@googlemaps/markerclusterer";
import {
  formatDriveTime,
  formatKm,
  type DiscoveryCrane,
  type DiscoveryVendorPoint,
  type LineRoute,
  type LineRouteOption,
} from "@/lib/discovery";
import {
  hasGoogleMapsAuthFailed,
  isGoogleMapsConfigured,
  loadGoogleMaps,
  onGoogleMapsAuthFailure,
  type GoogleMapsApi,
} from "@/lib/google-maps";
import { CraneMap } from "@/components/crane-map";
import { craneClusterSvg, cranePillSvg } from "@/components/crane-glyph";
import {
  CRANE_STATUS_VALUES,
  craneFill,
  craneStatusCompactLabel,
  type CraneStatus,
} from "@/lib/craneStatus";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/cn";
import { craneCodeText } from "@/components/ui/crane-code";
import { craneMakeModel } from "@/lib/format";

/**
 * Find cranes on Google Maps.
 *
 * The page keeps its Leaflet map as a fallback, but the route experience —
 * real roads, clickable alternatives, time/distance bubbles — is what a person
 * comparing mobilisations needs, and that is what the Maps JavaScript API
 * draws. Nothing here computes a distance or a duration: every number on a
 * bubble or in the card comes from the server.
 *
 * The map is created once and later changed by clearing and redrawing overlays.
 * Markers and clusters are rebuilt when the crane set changes; the route is
 * rebuilt when the selection or the chosen alternative changes, so a pending
 * request never leaves the previous shape half-removed.
 */

export interface GoogleMapRoute {
  /** The job site. */
  from: { lat: number; lng: number; label: string };
  /** The selected crane. */
  to: { lat: number; lng: number; label: string; craneId?: string };
  /** Primary first, straight from the server. */
  routes: LineRouteOption[];
  selectedRouteId: string;
  onSelectRoute: (routeId: string) => void;
  /** True only for the labelled straight-line fallback. */
  fallback: boolean;
  /** True while a fresh route is in flight; the previous one stays, faded. */
  loading?: boolean;
}

/** One road from the job site to a crane ticked for an RFQ. */
export interface GoogleMapMultiRoute {
  craneId: string;
  label: string;
  lat: number;
  lng: number;
  /** The list distance the server already returned, for a failed request. */
  fallbackKm: number | null;
  route: LineRoute | null;
  loading: boolean;
  failed: boolean;
}

export interface GoogleCraneMapProps {
  cranes: DiscoveryCrane[];
  /** @deprecated The map no longer has a vendor view; ignored. */
  vendorPoints?: DiscoveryVendorPoint[];
  site: { latitude: number; longitude: number } | null;
  /** The site's text label, for the map's own marker. */
  siteLabel?: string | null;
  selectedCraneId?: string | null;
  onSelect?: (craneId: string | null) => void;
  /** The route from the job site to the selected crane, when a line is open. */
  route?: GoogleMapRoute | null;
  /** Roads to every crane ticked for an RFQ (two or more). Replaces `route`. */
  multiRoutes?: GoogleMapMultiRoute[] | null;
  /** Fixed at map creation by Google, so the parent remounts the map when it changes. */
  theme?: "light" | "dark";
  /** Recommendations only show AVAILABLE cranes, so hide the status key there. */
  hideStatusLegend?: boolean;
  className?: string;
}

interface MapPoint {
  crane: DiscoveryCrane;
  lat: number;
  lng: number;
}

const INDIA_CENTER = { lat: 22.5, lng: 79 };
const INDIA_ZOOM = 5;

/** India bounding box, so a pin geocoded to the wrong country cannot zoom the browse map out to a world view. */
const INDIA_BOUNDS = { south: 6, west: 68, north: 38, east: 98 };

/**
 * The points to frame, intersected with India. A stray pin outside the box is
 * simply left off the viewport instead of stretching it across the world; when
 * no point falls inside India at all, the India frame is used.
 */
function indiaClampedBounds(
  points: MapPoint[],
  sitePoint: { lat: number; lng: number } | null,
): google.maps.LatLngBounds {
  const bounds = new google.maps.LatLngBounds();
  for (const point of points) bounds.extend({ lat: point.lat, lng: point.lng });
  if (sitePoint) bounds.extend(sitePoint);

  const sw = bounds.getSouthWest();
  const ne = bounds.getNorthEast();
  const south = Math.max(sw.lat(), INDIA_BOUNDS.south);
  const west = Math.max(sw.lng(), INDIA_BOUNDS.west);
  const north = Math.min(ne.lat(), INDIA_BOUNDS.north);
  const east = Math.min(ne.lng(), INDIA_BOUNDS.east);
  if (south > north || west > east) {
    return new google.maps.LatLngBounds(
      { lat: INDIA_BOUNDS.south, lng: INDIA_BOUNDS.west },
      { lat: INDIA_BOUNDS.north, lng: INDIA_BOUNDS.east },
    );
  }
  return new google.maps.LatLngBounds({ lat: south, lng: west }, { lat: north, lng: east });
}
/** The site marker shares the marker map, with a key no crane id can collide with. */
const SITE_MARKER_KEY = "__site__";
const MAP_ID = (import.meta.env.VITE_GOOGLE_MAP_ID ?? "").trim() || "DEMO_MAP_ID";

const NOT_CONFIGURED =
  "Google Maps is not configured, showing the basic map. Routes are unavailable.";

/**
 * Distinct from a missing key on purpose: a present key that Google refuses
 * (API not enabled, referrer restriction, billing) used to wear the same
 * "not configured" label, which sent people looking in the wrong place.
 */
const LOAD_FAILED =
  "Google Maps could not load, showing the basic map. Routes are unavailable. Check the browser key, its referrer restrictions and the Maps JavaScript API.";

/**
 * Google accepted the script but rejected the key, so the map would render in
 * its "for development purposes only" mode. The console line starting with
 * "Google Maps JavaScript API error" names the exact cause.
 */
const AUTH_FAILED =
  "Google Maps rejected the browser key (billing, API not enabled, referrer or invalid key), showing the basic map. Routes are unavailable. See the browser console for the exact error.";

const ROUTE_BLUE = "#1a73e8";
const ROUTE_ALT = "#8ea7c9";

/** One colour per crane on a multi-crane send, distinct on dark and light maps. */
export const MULTI_COLOURS = [
  "#ef4444", "#3b82f6", "#22c55e", "#f59e0b", "#a855f7",
  "#06b6d4", "#ec4899", "#84cc16", "#f97316", "#14b8a6",
];

interface HeatOverlays {
  overlay: google.maps.OverlayView | null;
}

export function GoogleCraneMap({
  cranes,
  site,
  siteLabel,
  selectedCraneId = null,
  onSelect,
  route = null,
  multiRoutes = null,
  theme = "dark",
  hideStatusLegend = false,
  className,
}: GoogleCraneMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<google.maps.Map | null>(null);
  const clustererRef = useRef<MarkerClusterer | null>(null);
  const markersRef = useRef(new Map<string, google.maps.marker.AdvancedMarkerElement>());
  const overlaysRef = useRef<{
    lines: google.maps.Polyline[];
    markers: google.maps.marker.AdvancedMarkerElement[];
  }>({ lines: [], markers: [] });
  const heatRef = useRef<HeatOverlays>({ overlay: null });
  const multiRef = useRef<{
    lines: google.maps.Polyline[];
    markers: google.maps.marker.AdvancedMarkerElement[];
  }>({ lines: [], markers: [] });
  const fittedRef = useRef(false);

  // The map's click handler is installed once, so it reads the latest callbacks
  // and selection through refs rather than capturing the first render.
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const selectedRef = useRef(selectedCraneId);
  selectedRef.current = selectedCraneId;

  const [api, setApi] = useState<GoogleMapsApi | null>(null);
  const [failure, setFailure] = useState<string | null>(() =>
    !isGoogleMapsConfigured()
      ? NOT_CONFIGURED
      : hasGoogleMapsAuthFailed()
        ? AUTH_FAILED
        : null,
  );
  const [ready, setReady] = useState(false);
  const [showHeat, setShowHeat] = useState(false);
  /** The key starts folded into one pill so it never covers pins. */
  const [legendOpen, setLegendOpen] = useState(false);
  const [unplacedOpen, setUnplacedOpen] = useState(false);

  const points = useMemo<MapPoint[]>(
    () =>
      cranes
        .map((crane) => ({
          crane,
          lat: crane.latitude === null ? NaN : Number(crane.latitude),
          lng: crane.longitude === null ? NaN : Number(crane.longitude),
        }))
        .filter((point) => Number.isFinite(point.lat) && Number.isFinite(point.lng)),
    [cranes],
  );

  const sitePoint = useMemo(
    () =>
      site && Number.isFinite(Number(site.latitude)) && Number.isFinite(Number(site.longitude))
        ? { lat: Number(site.latitude), lng: Number(site.longitude) }
        : null,
    [site],
  );

  /** Cranes with no coordinates: counted on the indicator and listed for fixing. */
  const unplaced = useMemo(() => {
    const placed = new Set(points.map((point) => point.crane.craneId));
    return cranes.filter((crane) => !placed.has(crane.craneId));
  }, [cranes, points]);

  // ------------------------------------------------------------ load the SDK
  useEffect(() => {
    if (!isGoogleMapsConfigured()) return;
    let cancelled = false;
    loadGoogleMaps()
      .then((libraries) => {
        if (!cancelled) setApi(libraries);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        // Keep the real reason in the console; the on-map note stays short.
        console.warn("[Google Maps]", error);
        setFailure(LOAD_FAILED);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // A rejected key is reported after the script loads, so it needs its own
  // listener: the load promise above resolves fine.
  useEffect(() => onGoogleMapsAuthFailure(() => setFailure(AUTH_FAILED)), []);

  // ---------------------------------------------------------------- the map
  useEffect(() => {
    const container = containerRef.current;
    if (!api || !container || mapRef.current) return;

    const map = new api.maps.Map(container, {
      center: INDIA_CENTER,
      zoom: INDIA_ZOOM,
      mapId: MAP_ID,
      colorScheme: theme === "light" ? "LIGHT" : "DARK",
      backgroundColor: theme === "light" ? "#eef0f3" : "#0a0b0d",
      gestureHandling: "greedy",
      mapTypeControl: false,
      streetViewControl: false,
      fullscreenControl: true,
      zoomControl: true,
      clickableIcons: false,
    });
    mapRef.current = map;

    map.addListener("click", () => onSelectRef.current?.(null));

    // Clusters are drawn by the map's own renderer below; the instance lives
    // across marker rebuilds so its projection work is not thrown away.
    const renderer: Renderer = {
      render: (cluster) => {
        const artwork = craneClusterSvg(cluster.count);
        // Bottom-centre anchoring puts the tail's tip on the cluster, like a pin.
        const content = document.createElement("div");
        content.innerHTML = artwork.html;
        content.style.cursor = "pointer";
        const position = cluster.position;
        const marker = new api.marker.AdvancedMarkerElement({
          position: position ?? null,
          content,
          title: `${cluster.count} cranes`,
          gmpClickable: true,
          zIndex: 200,
        });
        marker.addListener("gmp-click", () => {
          map.setZoom(Math.min(zoomOf(map) + 2, 18));
          if (position) map.panTo(position);
        });
        return marker;
      },
    };
    clustererRef.current = new MarkerClusterer({ map, markers: [], renderer });

    setReady(true);

    return () => {
      setReady(false);
      fittedRef.current = false;
      markersRef.current.forEach((marker) => {
        marker.map = null;
      });
      markersRef.current.clear();
      clustererRef.current?.clearMarkers();
      clustererRef.current = null;
      clearOverlays(overlaysRef.current);
      clearHeat(heatRef.current);
      heatRef.current = { overlay: null };
      google.maps.event.clearInstanceListeners(map);
      mapRef.current = null;
      container.innerHTML = "";
    };
  }, [api]);

  // A new result set is a new frame of reference, so the next marker pass may
  // frame the map again.
  useEffect(() => {
    fittedRef.current = false;
  }, [points]);

  // ------------------------------------------------------------ the markers
  useEffect(() => {
    const map = mapRef.current;
    const clusterer = clustererRef.current;
    if (!api || !ready || !map || !clusterer) return;

    markersRef.current.forEach((marker) => {
      marker.map = null;
    });
    markersRef.current.clear();
    clusterer.clearMarkers();

    const multiOpen = (multiRoutes?.length ?? 0) >= 2;
    // With a route open, the red destination pin replaces the site dot.
    if (sitePoint && !route && !multiOpen) {
      const marker = new api.marker.AdvancedMarkerElement({
        position: sitePoint,
        content: siteMarkerContent(siteLabel ?? "Job site"),
        title: siteLabel ?? "Job site",
        zIndex: 500,
      });
      marker.map = map;
      markersRef.current.set(SITE_MARKER_KEY, marker);
    }

    // With a route open, the destination is the red pin: its capacity pill
    // would sit exactly underneath it and hide the pin's point.
    const destinationCraneId = route?.to.craneId ?? null;
    const startIds = new Set(multiOpen ? multiRoutes!.map((item) => item.craneId) : []);

    const markers: google.maps.marker.AdvancedMarkerElement[] = [];
    for (const point of points) {
      if (point.crane.craneId === destinationCraneId || startIds.has(point.crane.craneId)) continue;
      const selected = point.crane.craneId === selectedCraneId;
      const artwork = cranePillSvg(point.crane.currentStatus, point.crane.capacityT, selected);
      const content = document.createElement("div");
      content.innerHTML = artwork.html;
      content.style.cursor = "pointer";

      const marker = new api.marker.AdvancedMarkerElement({
        position: { lat: point.lat, lng: point.lng },
        content,
        title: `${craneCodeText(point.crane.craneCode, point.crane.serialRegistrationNo)} · ${point.crane.vendorName}`,
        gmpClickable: true,
        zIndex: selected ? 1000 : 100,
      });
      marker.addListener("gmp-click", () => {
        onSelectRef.current?.(point.crane.craneId);
      });
      markersRef.current.set(point.crane.craneId, marker);
      markers.push(marker);
    }
    // Under the heat map the pins step aside; they are rebuilt when it closes.
    clusterer.addMarkers(showHeat ? [] : markers);

    // Frame the results once per result set, unless a route owns the viewport.
    // Clamped to India so one bad pin cannot open a world view.
    if (!route && !fittedRef.current && points.length > 0) {
      fitBounds(map, api, indiaClampedBounds(points, sitePoint), 56);
      fittedRef.current = true;
    }
    // `route` is intentionally read, but a route change must not rebuild pins.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, ready, points, selectedCraneId, sitePoint, siteLabel, route?.to.craneId, Boolean(route), multiRoutes, showHeat]);

  // Bring the selected crane into view. A crane hidden inside a cluster has no
  // map of its own, so selecting it zooms until the cluster splits.
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map || !selectedCraneId) return;
    const point = points.find((candidate) => candidate.crane.craneId === selectedCraneId);
    if (!point) return;

    const position = { lat: point.lat, lng: point.lng };
    const bounds = map.getBounds();
    const marker = markersRef.current.get(selectedCraneId);
    const hidden = !marker || marker.map === null;
    if (!bounds?.contains(position)) {
      map.panTo(position);
      if (zoomOf(map) < 10) map.setZoom(10);
    } else if (hidden) {
      map.setZoom(Math.max(zoomOf(map) + 2, 10));
      map.panTo(position);
    }
  }, [ready, selectedCraneId, points, route?.to.craneId]);

  // ----------------------------------------------------------------- routes
  useEffect(() => {
    const map = mapRef.current;
    if (!api || !ready || !map) return;

    clearOverlays(overlaysRef.current);
    overlaysRef.current = { lines: [], markers: [] };
    if (!route) return;

    const lines: google.maps.Polyline[] = [];
    const markers: google.maps.marker.AdvancedMarkerElement[] = [];
    const bounds = new google.maps.LatLngBounds();

    bounds.extend(route.from);
    bounds.extend(route.to);

    const decoded = route.routes.map((option) => {
      const path =
        option.encodedPolyline && !route.fallback
          ? api.geometry.encoding.decodePath(option.encodedPolyline)
          : null;
      if (path) {
        for (const point of path) bounds.extend(point);
      }
      return { option, path };
    });

    // Endpoints are always drawn, even before the first route arrives: the
    // question "where are the two ends" has an answer before the road does.
    // The job site's white dot is the map's own site marker, so only the
    // destination needs drawing here.
    // The crane is where the journey starts (A, green); the job site is where
    // it ends (B, red).
    markers.push(
      startDot(api, map, route.to, "#3c4043", route.to.label, route.loading === true),
      destinationRedPin(api, map, route.from, route.loading === true),
    );

    const fade = route.loading === true;

    decoded.forEach(({ option, path }, index) => {
      const selected = option.id === route.selectedRouteId;
      const fallbackLine = route.fallback || !path || path.length < 2;
      const pointsOnPath = fallbackLine
        ? [route.from, route.to]
        : path;

      if (fallbackLine) {
        const dashed = new api.maps.Polyline({
          path: pointsOnPath,
          strokeOpacity: 0,
          zIndex: selected ? 50 : 20,
          clickable: true,
          icons: [
            {
              icon: {
                path: "M 0,-1 0,1",
                strokeOpacity: fade ? 0.4 : 0.9,
                strokeColor: selected ? ROUTE_BLUE : ROUTE_ALT,
                scale: 3,
              },
              offset: "0",
              repeat: "14px",
            },
          ],
        });
        dashed.addListener("click", (event: google.maps.MapMouseEvent) => {
          event.stop();
          route.onSelectRoute(option.id);
        });
        dashed.setMap(map);
        lines.push(dashed);
      } else {
        const casing = new api.maps.Polyline({
          path: pointsOnPath,
          strokeColor: "#ffffff",
          strokeOpacity: fade ? 0.25 : selected ? 0.92 : 0.5,
          strokeWeight: selected ? 9 : 7,
          zIndex: selected ? 40 : 10,
          clickable: false,
        });
        casing.setMap(map);
        lines.push(casing);

        const line = new api.maps.Polyline({
          path: pointsOnPath,
          strokeColor: selected ? ROUTE_BLUE : ROUTE_ALT,
          strokeOpacity: fade ? 0.35 : selected ? 1 : 0.72,
          strokeWeight: selected ? 6 : 5,
          zIndex: selected ? 50 : 20,
          clickable: true,
        });
        line.addListener("click", (event: google.maps.MapMouseEvent) => {
          event.stop();
          route.onSelectRoute(option.id);
        });
        line.setMap(map);
        lines.push(line);
      }

      // A bubble on every option, spread along the path so two labels for two
      // nearly identical roads do not sit on top of each other.
      const fraction = selected ? 0.5 : index === 1 ? 0.38 : 0.64;
      const position = pointAtFraction(api, pointsOnPath, fraction);
      const bubble = new api.marker.AdvancedMarkerElement({
        position,
        content: bubbleContent(option, selected, route.fallback, route.loading === true),
        title: option.via ?? option.id,
        gmpClickable: true,
        zIndex: selected ? 120 : 110,
      });
      bubble.addListener("gmp-click", () => route.onSelectRoute(option.id));
      bubble.map = map;
      markers.push(bubble);
    });

    fitBounds(map, api, bounds, 72, route ? 220 : 72);

    overlaysRef.current = { lines, markers };
  }, [api, ready, route]);

  // ------------------------------------------------------------------- heat
  // A smooth density surface (blue → green → yellow → red), not a grid: each
  // crane stamps a soft radial blob, overlapping blobs add up, and the summed
  // intensity is mapped through a colour ramp. Drawn on a canvas in the map's
  // own overlay pane so it pans and zooms with the map and sits under labels.
  useEffect(() => {
    const map = mapRef.current;
    if (!api || !ready || !map) return;

    clearHeat(heatRef.current);
    heatRef.current = { overlay: null };
    if (!showHeat) return;

    const overlay = createHeatOverlay(
      map,
      points.map((point) => ({ lat: point.lat, lng: point.lng })),
    );
    overlay.setMap(map);
    heatRef.current = { overlay };
    const listener = map.addListener("idle", () => overlay.redraw());

    return () => {
      listener.remove();
      clearHeat(heatRef.current);
      heatRef.current = { overlay: null };
    };
  }, [api, ready, showHeat, points]);

  // ------------------------------------------------------ multi-crane routes
  useEffect(() => {
    const map = mapRef.current;
    if (!api || !ready || !map) return;

    clearOverlays(multiRef.current);
    multiRef.current = { lines: [], markers: [] };
    if (!multiRoutes || multiRoutes.length < 2 || !site) return;

    const from = { lat: Number(site.latitude), lng: Number(site.longitude) };
    const lines: google.maps.Polyline[] = [];
    const markers: google.maps.marker.AdvancedMarkerElement[] = [];
    const bounds = new google.maps.LatLngBounds();
    bounds.extend(from);

    // Routes from one site share highways. The longest is drawn widest and at
    // the bottom, each shorter one thinner on top, so a shared stretch shows
    // every colour as nested stripes instead of the last line hiding the rest.
    const lengthOf = (item: GoogleMapMultiRoute) => {
      const option = item.route?.routes.find((o) => o.isPrimary) ?? item.route?.routes[0];
      return option?.km ?? item.fallbackKm ?? 0;
    };
    const rankFromLongest = new Map(
      [...multiRoutes]
        .sort((a, b) => lengthOf(b) - lengthOf(a))
        .map((item, rank) => [item.craneId, rank]),
    );
    const widest = 4 + 3 * (multiRoutes.length - 1);

    multiRoutes.forEach((item, index) => {
      const colour = MULTI_COLOURS[index % MULTI_COLOURS.length]!;
      const rank = rankFromLongest.get(item.craneId) ?? index;
      const weight = Math.max(3, widest - 3 * rank);
      const to = { lat: item.lat, lng: item.lng };
      const option = item.route?.routes.find((o) => o.isPrimary) ?? item.route?.routes[0];
      const road =
        option?.encodedPolyline && item.route?.method !== "straight_line"
          ? api.geometry.encoding.decodePath(option.encodedPolyline)
          : null;
      bounds.extend(to);
      if (road) for (const point of road) bounds.extend(point);

      if (road && road.length > 1) {
        lines.push(
          new api.maps.Polyline({
            path: road,
            strokeColor: "#0b0c0e",
            strokeOpacity: 0.55,
            strokeWeight: weight + 3,
            zIndex: 300 + rank * 2,
            map,
          }),
          new api.maps.Polyline({
            path: road,
            strokeColor: colour,
            strokeOpacity: item.loading ? 0.5 : 1,
            strokeWeight: weight,
            zIndex: 301 + rank * 2,
            map,
          }),
        );
      } else if (!item.loading) {
        // No road came back: a dashed, labelled straight line, never a fake road.
        lines.push(
          new api.maps.Polyline({
            path: [from, to],
            strokeOpacity: 0,
            icons: [
              {
                icon: { path: "M 0,-1 0,1", strokeOpacity: 1, strokeColor: colour, scale: 3 },
                offset: "0",
                repeat: "14px",
              },
            ],
            zIndex: 310,
            map,
          }),
        );
      }

      markers.push(startDot(api, map, to, colour, item.label, false, String(index + 1)));

    });

    markers.push(destinationRedPin(api, map, { ...from, label: "Job site (destination)" }, false));

    fitBounds(map, api, bounds, 80, 80);
    multiRef.current = { lines, markers };
    return () => {
      clearOverlays(multiRef.current);
      multiRef.current = { lines: [], markers: [] };
    };
  }, [api, ready, multiRoutes, site]);

  const fitAll = () => {
    const map = mapRef.current;
    if (!api || !map || points.length === 0) return;
    fitBounds(map, api, indiaClampedBounds(points, sitePoint), 56);
  };

  // The key is missing or the script failed: the screen keeps a map, just not
  // this one. No route is drawn on the fallback — its dashed line would be a
  // route the server never returned.
  if (failure) {
    return (
      <div className={cn("relative overflow-hidden bg-ink-950", className)}>
        <CraneMap
          className="h-full w-full"
          cranes={cranes}
          site={site}
          selectedCraneId={selectedCraneId}
          hideStatusLegend={hideStatusLegend}
          onSelect={onSelect}
        />
        <div className="pointer-events-none absolute inset-x-0 top-3 z-[900] flex justify-center px-3">
          <p className="max-w-md rounded-xl border border-amber-500/35 bg-ink-900/95 px-3 py-1.5 text-center text-[14px] leading-snug text-amber-700 shadow-lg backdrop-blur">
            {failure}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className={cn("relative overflow-hidden bg-ink-950", className)}>
      <div ref={containerRef} className="h-full w-full" />

      {!ready ? (
        <div className="absolute inset-0 z-[700] flex items-center justify-center bg-ink-950">
          <p className="rounded-full border border-ink-800 bg-ink-900 px-3 py-1.5 text-[14px] text-neutral-400 shadow-lg">
            Loading the map…
          </p>
        </div>
      ) : null}

      <div className="absolute top-3 right-3 z-[800] flex flex-col items-end gap-2">
        <div className="flex items-center gap-2 rounded-lg border border-ink-800 bg-ink-900/95 px-2.5 py-1.5 text-[14px] text-neutral-400 shadow-lg backdrop-blur">
          <label className="flex cursor-pointer items-center gap-1.5">
            <input
              type="checkbox"
              checked={showHeat}
              onChange={(event) => setShowHeat(event.target.checked)}
              className="accent-accent-500"
            />
            Heat map
          </label>
        </div>
        {showHeat ? (
          <div className="flex items-center gap-2 rounded-lg border border-ink-800 bg-ink-900/95 px-2.5 py-1.5 text-[14px] text-neutral-300 shadow-lg backdrop-blur">
            Fewer
            <span
              className="inline-block h-2.5 w-24 rounded-full"
              style={{ background: "linear-gradient(90deg,#3b82f6,#22c55e,#facc15,#ef4444)" }}
            />
            More
          </div>
        ) : null}
        <button
          type="button"
          onClick={fitAll}
          className="rounded-lg border border-ink-800 bg-ink-900/95 px-2.5 py-1.5 text-[14px] font-medium text-neutral-300 shadow-lg backdrop-blur hover:text-white"
        >
          Fit all
        </button>
      </div>

      {multiRoutes && multiRoutes.length >= 2 && site ? (
        <ol
          aria-label="Routes to the job site"
          className="pointer-events-none absolute bottom-8 left-3 z-[800] max-w-[calc(100%-6rem)] space-y-1 rounded-xl border border-ink-800 bg-ink-900/95 px-3 py-2 text-[13px] shadow-lg backdrop-blur"
        >
          {multiRoutes.map((item, index) => {
            const option = item.route?.routes.find((o) => o.isPrimary) ?? item.route?.routes[0];
            const time = option ? formatDriveTime(option.durationMin) : null;
            const facts = [formatKm(option?.km ?? item.fallbackKm), time]
              .filter((part) => part && part !== "—")
              .join(" · ");
            return (
              <li key={item.craneId} className="flex items-center gap-2">
                <span
                  aria-hidden
                  className="flex size-[18px] shrink-0 items-center justify-center rounded-full text-[11px] font-bold text-[#fff]"
                  style={{ backgroundColor: MULTI_COLOURS[index % MULTI_COLOURS.length] }}
                >
                  {index + 1}
                </span>
                <span className="truncate font-semibold text-neutral-100">{item.label}</span>
                <span className="shrink-0 text-neutral-400 tabular-nums">
                  {facts || (item.loading ? "…" : item.failed ? "No route" : "")}
                </span>
              </li>
            );
          })}
        </ol>
      ) : null}

      <div className="pointer-events-none absolute top-3 left-3 z-[800] flex max-w-[calc(100%-15rem)] flex-col items-start gap-1.5">
        <button
          type="button"
          onClick={() => setLegendOpen((open) => !open)}
          aria-expanded={legendOpen}
          className="pointer-events-auto flex items-center gap-1.5 rounded-full border border-ink-800 bg-ink-900/95 px-3 py-1.5 text-[13px] font-medium text-neutral-300 shadow-lg backdrop-blur transition-[color,scale] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] hover:text-white active:scale-[0.97]"
        >
          {points.length} of {cranes.length} cranes on map
          <span className="text-neutral-500">· Legend</span>
          <ChevronDown
            className={cn("size-3.5 text-neutral-500 transition-transform duration-150", legendOpen && "rotate-180")}
            aria-hidden
          />
        </button>
        {legendOpen && !showHeat ? (
          <ul className="flex flex-col gap-1 rounded-lg border border-ink-800 bg-ink-900/95 px-3 py-2 text-[13px] text-neutral-400 shadow-lg backdrop-blur transition-[opacity,scale] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] origin-top-left starting:scale-[0.97] starting:opacity-0 motion-reduce:transition-none">
            {/* Pins are hidden under the heat map, so their key would mislead. */}
            {hideStatusLegend
              ? null
              : CRANE_STATUS_VALUES.map((status) => <LegendItem key={status} status={status} />)}
            <li className="flex items-center gap-1.5">
              <span className="inline-block size-2.5 rounded-full bg-accent-500 ring-2 ring-ink-900" />
              Job site
            </li>
          </ul>
        ) : null}

        {unplaced.length > 0 ? (
          <button
            type="button"
            onClick={() => setUnplacedOpen((open) => !open)}
            aria-expanded={unplacedOpen}
            className="pointer-events-auto flex items-center gap-1.5 rounded-full border border-amber-500/35 bg-ink-900/95 px-3 py-1.5 text-[13px] font-medium text-amber-700 shadow-lg backdrop-blur transition-[color,scale] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] hover:text-amber-600 active:scale-[0.97]"
          >
            {unplaced.length} not on map
            <ChevronDown
              className={cn("size-3.5 transition-transform duration-150", unplacedOpen && "rotate-180")}
              aria-hidden
            />
          </button>
        ) : null}
        {unplacedOpen && unplaced.length > 0 ? (
          <ul className="pointer-events-auto flex max-h-64 flex-col gap-1.5 overflow-auto rounded-lg border border-ink-800 bg-ink-900/95 px-3 py-2 text-[13px] shadow-lg backdrop-blur">
            {unplaced.map((crane) => (
              <li key={crane.craneId} className="flex flex-col border-b border-ink-800 pb-1.5 last:border-b-0 last:pb-0">
                <span className="font-medium text-white">
                  {craneMakeModel(crane.make, crane.model)}
                  <span className="ml-1.5 font-mono text-[12px] font-normal text-neutral-500">
                    {crane.craneCode}
                  </span>
                </span>
                <span className="text-neutral-400">
                  {crane.serialRegistrationNo}
                  {crane.currentLocation ? ` · ${crane.currentLocation}` : ""}
                  {crane.vendorName ? ` · ${crane.vendorName}` : ""}
                </span>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ helpers */

function LegendItem({ status }: { status: CraneStatus }) {
  return (
    <li className="flex items-center gap-1.5">
      <span
        aria-hidden
        className="inline-block size-2.5 rounded-sm ring-1 ring-ink-700"
        style={{ backgroundColor: craneFill(status) }}
      />
      {craneStatusCompactLabel(status)}
    </li>
  );
}


function clearOverlays(overlays: {
  lines: google.maps.Polyline[];
  markers: google.maps.marker.AdvancedMarkerElement[];
}) {
  for (const line of overlays.lines) line.setMap(null);
  for (const marker of overlays.markers) marker.map = null;
}

function clearHeat(heat: HeatOverlays) {
  heat.overlay?.setMap(null);
}

/** Colour ramp for the density surface, cool to hot. */
function heatRamp(): Uint8ClampedArray {
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 256;
  const ctx = canvas.getContext("2d")!;
  const gradient = ctx.createLinearGradient(0, 0, 0, 256);
  gradient.addColorStop(0.0, "rgba(59,130,246,0)");
  gradient.addColorStop(0.15, "rgba(59,130,246,0.85)");
  gradient.addColorStop(0.4, "rgba(34,197,94,0.9)");
  gradient.addColorStop(0.65, "rgba(250,204,21,0.95)");
  gradient.addColorStop(1.0, "rgba(239,68,68,1)");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 1, 256);
  return ctx.getImageData(0, 0, 1, 256).data;
}

/**
 * A canvas overlay that paints crane density. It covers the viewport plus half
 * a screen on every side so a pan does not expose an unpainted edge before the
 * map settles and `redraw` runs.
 */
function createHeatOverlay(
  map: google.maps.Map,
  coords: Array<{ lat: number; lng: number }>,
): google.maps.OverlayView & { redraw: () => void } {
  const ramp = heatRamp();
  class HeatOverlay extends google.maps.OverlayView {
    private canvas: HTMLCanvasElement | null = null;

    onAdd() {
      const canvas = document.createElement("canvas");
      canvas.style.cssText = "position:absolute;pointer-events:none;";
      this.canvas = canvas;
      this.getPanes()?.overlayLayer.appendChild(canvas);
    }

    onRemove() {
      this.canvas?.remove();
      this.canvas = null;
    }

    redraw() {
      this.draw();
    }

    draw() {
      const canvas = this.canvas;
      const projection = this.getProjection();
      const div = map.getDiv();
      if (!canvas || !projection) return;

      const viewW = div.clientWidth;
      const viewH = div.clientHeight;
      const padX = Math.round(viewW / 2);
      const padY = Math.round(viewH / 2);
      const width = viewW + padX * 2;
      const height = viewH + padY * 2;

      // Where the viewport's top-left corner is in overlay-pane pixels.
      const bounds = map.getBounds();
      if (!bounds) return;
      const ne = bounds.getNorthEast();
      const sw = bounds.getSouthWest();
      const topLeft = projection.fromLatLngToDivPixel(new google.maps.LatLng(ne.lat(), sw.lng()));
      if (!topLeft) return;
      const originX = topLeft.x - padX;
      const originY = topLeft.y - padY;

      canvas.width = width;
      canvas.height = height;
      canvas.style.left = `${originX}px`;
      canvas.style.top = `${originY}px`;
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;

      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.clearRect(0, 0, width, height);

      // Blob radius grows with zoom so clusters stay readable at every level.
      const zoom = map.getZoom() ?? 5;
      const radius = Math.max(26, Math.min(90, 22 + (zoom - 4) * 9));

      // 1. Stamp soft blobs; overlapping alpha accumulates into intensity.
      for (const coord of coords) {
        const pixel = projection.fromLatLngToDivPixel(new google.maps.LatLng(coord.lat, coord.lng));
        if (!pixel) continue;
        const x = pixel.x - originX;
        const y = pixel.y - originY;
        if (x < -radius || y < -radius || x > width + radius || y > height + radius) continue;
        const blob = ctx.createRadialGradient(x, y, 0, x, y, radius);
        blob.addColorStop(0, "rgba(0,0,0,0.30)");
        blob.addColorStop(1, "rgba(0,0,0,0)");
        ctx.fillStyle = blob;
        ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
      }

      // 2. Colourise by accumulated alpha.
      const image = ctx.getImageData(0, 0, width, height);
      const data = image.data;
      for (let i = 3; i < data.length; i += 4) {
        const alpha = data[i]!;
        if (alpha === 0) continue;
        const r = alpha * 4;
        data[i - 3] = ramp[r]!;
        data[i - 2] = ramp[r + 1]!;
        data[i - 1] = ramp[r + 2]!;
        data[i] = Math.min(ramp[r + 3]!, 215);
      }
      ctx.putImageData(image, 0, 0);
    }
  }
  return new HeatOverlay() as google.maps.OverlayView & { redraw: () => void };
}

/**
 * The default AdvancedMarkerElement anchor is the bottom centre of its content,
 * so a round artwork is wrapped in a box half its height: the box's bottom
 * centre then lands on the circle's centre.
 */
function siteMarkerContent(label: string) {
  const wrapper = document.createElement("div");
  wrapper.style.cssText = "position:relative;width:22px;height:11px;";
  wrapper.innerHTML =
    `<span style="position:absolute;top:0;left:0;width:22px;height:22px;border-radius:9999px;` +
    `background:#ffffff;border:3px solid #111827;box-sizing:border-box;` +
    `box-shadow:0 0 0 3px rgba(255,255,255,0.45);"></span>` +
    `<span style="position:absolute;left:50%;bottom:26px;transform:translateX(-50%);` +
    `white-space:nowrap;background:#111827;color:#ffffff;border:1px solid #3f3f46;` +
    `border-radius:9999px;padding:2px 7px;font:600 12px/1.3 system-ui,sans-serif;` +
    `box-shadow:0 4px 12px rgba(0,0,0,0.5);">${escapeHtml(label)}</span>`;
  return wrapper;
}

/** Google-style start: a white dot with a dark ring and the crane's name beside it. */
function startDot(
  api: GoogleMapsApi,
  map: google.maps.Map,
  at: { lat: number; lng: number },
  ring: string,
  label: string,
  faded: boolean,
  text?: string,
) {
  const wrap = document.createElement("div");
  wrap.style.cssText = "position:relative;width:22px;height:22px;transform:translateY(50%);";
  const dot = document.createElement("div");
  dot.style.cssText = `box-sizing:border-box;width:22px;height:22px;border-radius:50%;background:#fff;border:6px solid ${ring};box-shadow:0 2px 6px rgba(0,0,0,.5);display:flex;align-items:center;justify-content:center;font:700 12px system-ui,sans-serif;color:${ring};`;
  if (text) {
    dot.style.border = `3px solid ${ring}`;
    dot.textContent = text;
  }
  const tag = document.createElement("div");
  tag.textContent = label;
  tag.style.cssText =
    "position:absolute;left:28px;top:50%;transform:translateY(-50%);white-space:nowrap;font:700 15px system-ui,sans-serif;color:#111827;text-shadow:-1px -1px 0 #fff,1px -1px 0 #fff,-1px 1px 0 #fff,1px 1px 0 #fff;";
  wrap.append(dot);
  if (!text) wrap.append(tag);
  const marker = new api.marker.AdvancedMarkerElement({
    position: { lat: Number(at.lat), lng: Number(at.lng) },
    content: wrap,
    title: label,
    zIndex: 600,
  });
  if (faded) marker.element.style.opacity = "0.55";
  marker.map = map;
  return marker;
}

/** The destination: the standard red pin. */
function destinationRedPin(
  api: GoogleMapsApi,
  map: google.maps.Map,
  at: { lat: number; lng: number; label: string },
  faded: boolean,
) {
  const pin = new api.marker.PinElement({
    background: "#ea4335",
    borderColor: "#b31412",
    glyphColor: "#7a1410",
    scale: 1.3,
  });
  const marker = new api.marker.AdvancedMarkerElement({
    position: { lat: Number(at.lat), lng: Number(at.lng) },
    content: pin.element,
    title: at.label,
    zIndex: 700,
  });
  if (faded) marker.element.style.opacity = "0.55";
  marker.map = map;
  return marker;
}
const CAR_ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" ' +
  'fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" ' +
  'stroke-linejoin="round" aria-hidden="true"><path d="M19 17h2l.64-2.54a6 6 0 0 0-1.65-5.28' +
  'L18 6.5 16 5H8L6 6.5 4.01 9.18a6 6 0 0 0-1.65 5.28L3 17h2"/><path d="M14 17H9"/>' +
  '<circle cx="6.5" cy="17.5" r="2.5"/><circle cx="17.5" cy="17.5" r="2.5"/></svg>';

function bubbleContent(
  option: LineRouteOption,
  selected: boolean,
  fallback: boolean,
  faded: boolean,
) {
  const time = fallback
    ? "Approx."
    : (formatDriveTime(option.durationMin) ?? formatKm(option.km));
  const distance = fallback ? `~${formatKm(option.km)}` : formatKm(option.km);
  const detail = fallback ? `${distance} · no road route` : distance;

  const card = document.createElement("div");
  card.style.cssText =
    "display:flex;align-items:center;gap:6px;padding:5px 8px;border-radius:12px;" +
    `cursor:pointer;box-shadow:0 6px 18px rgba(0,0,0,0.45);border:1px solid ${
      selected ? "#1a73e8" : "#e5e7eb"
    };background:${selected ? ROUTE_BLUE : "#ffffff"};color:${selected ? "#ffffff" : "#111827"};` +
    `opacity:${faded ? "0.55" : "1"};font-family:system-ui,sans-serif;`;
  card.innerHTML =
    `<span style="display:flex;align-items:center;justify-content:center;width:18px;height:18px;">` +
    CAR_ICON +
    `</span><span style="display:block;text-align:left;line-height:1.15;">` +
    `<span style="display:block;font-size:13px;font-weight:700;white-space:nowrap;">${escapeHtml(
      time,
    )}</span>` +
    `<span style="display:block;font-size:11px;font-weight:500;white-space:nowrap;opacity:0.8;">${escapeHtml(
      detail,
    )}</span></span>`;
  return card;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * A point roughly `fraction` along a decoded path, found by walking it. ~50% is
 * a useful place for a label: far enough from both ends that it does not cover
 * the job site or the crane.
 */
function pointAtFraction(
  api: GoogleMapsApi,
  path: Array<google.maps.LatLng | google.maps.LatLngLiteral>,
  fraction: number,
): google.maps.LatLngLiteral {
  if (path.length === 0) return { lat: 0, lng: 0 };
  if (path.length === 1) return coordinate(path[0]!);

  const segments: number[] = [];
  let total = 0;
  for (let index = 1; index < path.length; index += 1) {
    const between = api.geometry.spherical.computeDistanceBetween(
      path[index - 1] as google.maps.LatLng,
      path[index] as google.maps.LatLng,
    );
    segments.push(between);
    total += between;
  }
  if (total <= 0) return coordinate(path[0]!);

  let target = total * Math.min(0.92, Math.max(0.08, fraction));
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index]!;
    if (target <= segment) {
      const start = coordinate(path[index]!);
      const end = coordinate(path[index + 1]!);
      const ratio = segment === 0 ? 0 : target / segment;
      return {
        lat: start.lat + (end.lat - start.lat) * ratio,
        lng: start.lng + (end.lng - start.lng) * ratio,
      };
    }
    target -= segment;
  }
  return coordinate(path[path.length - 1]!);
}

/**
 * A `LatLng` exposes `lat()`; a `LatLngLiteral` exposes `lat`. Decoded paths
 * are `LatLng`s and the fallback is literals, so both are read through here.
 */
function coordinate(point: google.maps.LatLng | google.maps.LatLngLiteral): {
  lat: number;
  lng: number;
} {
  return {
    lat: typeof point.lat === "function" ? point.lat() : point.lat,
    lng: typeof point.lng === "function" ? point.lng() : point.lng,
  };
}

/** Google's `getZoom` may be undefined before the first idle event. */
function zoomOf(map: google.maps.Map): number {
  return map.getZoom() ?? INDIA_ZOOM;
}

/**
 * Fits the map with room for the floating chrome. The bottom padding is larger
 * than the top because the summary card sits over the bottom of the map.
 */
function fitBounds(
  map: google.maps.Map,
  api: GoogleMapsApi,
  bounds: google.maps.LatLngBounds,
  padding: number,
  bottomPadding = padding,
) {
  if (bounds.isEmpty()) return;
  const northEast = bounds.getNorthEast();
  const southWest = bounds.getSouthWest();
  if (northEast.equals(southWest)) {
    map.setCenter(northEast);
    map.setZoom(11);
    return;
  }
  map.fitBounds(bounds, {
    top: padding,
    right: padding,
    bottom: bottomPadding,
    left: padding,
  });
  // `fitBounds` on a vector map can land too tight at the largest zoom; the
  // screen is for a journey, not a street.
  const zoom = map.getZoom();
  if (typeof zoom === "number" && zoom > 14) map.setZoom(14);
  void api;
}
