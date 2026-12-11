import { env } from "../config/env";
import { findListedCity, toStateCode } from "./cityList";

/**
 * Geocoding and distance, behind an interface (brief 6.8).
 *
 * Google Maps is now the chosen provider: the Geocoding API turns an address
 * into a coordinate and the Routes API returns a real road distance. `stub`
 * and `disabled` remain for development, tests, and a deployment that has not
 * been given a key.
 *
 * Three things hold whichever provider is selected:
 *
 * 1. **The stub is never used in production.** It invents coordinates, and a
 *    fabricated pin on a real crane is worse than no pin — it would flow into
 *    distance sorting and candidate lists as though it were real. With
 *    `disabled` in production `geocode` always fails, which is brief 6.8's
 *    "cranes stay location unverified", and the vendor is prompted to drop a
 *    pin by hand.
 * 2. **A failed geocode is never fatal.** Brief 6.3 requires the crane to be
 *    saved anyway and flagged unverified, so every failure path here is a
 *    value the caller can handle, not an exception it must catch.
 * 3. **An approximation is labelled as one.** The stub's road distance is a
 *    straight line scaled by a detour factor and reported as `straight_line`;
 *    only a routed answer is reported as `road`.
 */

export interface GeoPoint {
  lat: number;
  lng: number;
}

export type GeocodeResult =
  | { ok: true; point: GeoPoint; provider: string }
  | { ok: false; reason: string };

export type DistanceMethod = "road" | "straight_line";

export type DistanceResult =
  | { ok: true; km: number; method: DistanceMethod; provider: string }
  | { ok: false; reason: string };

/**
 * One drivable route option, for drawing the mobilisation route.
 *
 * The polyline stays **encoded**: the browser has the Maps JavaScript geometry
 * library and decodes it there. Shipping a decoded vertex array would make the
 * response several times larger, and decoding is arithmetic the client already
 * owns.
 */
export interface RouteOption {
  /** "r0", "r1", … — stable within one response, used as the selection key. */
  id: string;
  /** Google's recommended route. Exactly one option carries this. */
  isPrimary: boolean;
  km: number;
  /** Drive time in whole minutes, or null when Google did not return one. */
  durationMin: number | null;
  /** The road the route is described by, e.g. "NH 48". */
  via: string | null;
  encodedPolyline: string | null;
}

/**
 * One end of a route: a coordinate, or a place name for the router to find
 * itself (the way Google Maps accepts "Pune, Maharashtra"). A place name is
 * used only when there is no stored pin and the geocoder could not make one.
 */
export type RouteWaypoint = GeoPoint | { address: string };

function isPointWaypoint(waypoint: RouteWaypoint): waypoint is GeoPoint {
  return "lat" in waypoint;
}

export type RoutesResult =
  | {
      ok: true;
      routes: RouteOption[];
      provider: string;
      /** Where the router placed each end. Present when Google reports it. */
      origin?: GeoPoint;
      destination?: GeoPoint;
    }
  | { ok: false; reason: string };

/** The address pieces a reverse lookup can return, all optional in practice. */
export interface GeocodedAddress {
  /** A human-readable place — the locality or sublocality. */
  currentLocation: string | null;
  /** The state name, e.g. "Gujarat". */
  stateName: string | null;
  /** The state's short code where the provider gives one, e.g. "GJ". */
  stateCode: string | null;
  pincode: string | null;
}

export type ReverseGeocodeResult =
  | { ok: true; address: GeocodedAddress; provider: string }
  | { ok: false; reason: string };

export interface GeoProvider {
  /** Recorded on the crane as `geocodedBy` so a coordinate is traceable. */
  readonly name: string;
  /** True when coordinates from this provider are real rather than synthetic. */
  readonly isAuthoritative: boolean;
  geocode(input: { location: string; state: string; pincode?: string | null }): Promise<GeocodeResult>;
  roadDistance(origin: GeoPoint, destination: GeoPoint): Promise<DistanceResult>;
  /**
   * The drivable route options between two points, for the map's route line.
   * Optional because it is the billed call (polylines and alternatives sit on a
   * higher SKU): a provider or deployment that has not opted in simply has no
   * route to draw, and the screen keeps its labelled straight line.
   */
  roadRoutes?(origin: RouteWaypoint, destination: RouteWaypoint): Promise<RoutesResult>;
  /**
   * Turns a coordinate back into an address. Optional on purpose: a provider
   * that cannot do this (the stub, the disabled provider) leaves it out, so an
   * address is never invented for a pin the vendor dropped.
   */
  reverseGeocode?(point: GeoPoint): Promise<ReverseGeocodeResult>;
}

/**
 * India's bounding box (brief 5.2). Coordinates outside it are rejected with a
 * message the vendor can act on. The same bounds exist as a CHECK constraint in
 * the database; this is the friendly layer in front of it.
 */
export const INDIA_BOUNDS = { minLat: 6, maxLat: 38, minLng: 68, maxLng: 98 } as const;

export function isInsideIndia(point: GeoPoint): boolean {
  return (
    point.lat >= INDIA_BOUNDS.minLat &&
    point.lat <= INDIA_BOUNDS.maxLat &&
    point.lng >= INDIA_BOUNDS.minLng &&
    point.lng <= INDIA_BOUNDS.maxLng
  );
}

export class OutsideIndiaError extends Error {
  constructor(point: GeoPoint) {
    super(
      `That pin is outside India (latitude ${point.lat.toFixed(4)}, longitude ${point.lng.toFixed(
        4,
      )}). Drag the pin to the crane's location.`,
    );
    this.name = "OutsideIndiaError";
  }
}

/** Great-circle distance in km. Real arithmetic, unlike the stub's road figure. */
export function straightLineKm(a: GeoPoint, b: GeoPoint): number {
  const R = 6371;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.sin(dLng / 2) ** 2 * Math.cos(lat1) * Math.cos(lat2);
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Deterministic pseudo-coordinate for a location string.
 *
 * A hash rather than a constant, so two different crane locations do not
 * collapse onto one pin — which would make the distance-sorted lists of M4 look
 * plausible while being meaningless.
 */
function syntheticPoint(seed: string): GeoPoint {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const lat = INDIA_BOUNDS.minLat + 1 + ((h >>> 8) % 10000) / 10000 * (INDIA_BOUNDS.maxLat - INDIA_BOUNDS.minLat - 2);
  const lng = INDIA_BOUNDS.minLng + 1 + ((h >>> 20) % 10000) / 10000 * (INDIA_BOUNDS.maxLng - INDIA_BOUNDS.minLng - 2);
  return { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) };
}

/**
 * Development and test provider (brief 6.8: "a stub that returns fixed test
 * coordinates and distances").
 *
 * Its road distance is synthetic — the straight line scaled by a detour factor
 * — and is labelled `straight_line` so nothing downstream can mistake it for a
 * routed figure. Brief 6.9 requires that distinction to be visible to the user.
 */
class StubGeoProvider implements GeoProvider {
  readonly name = "stub";
  readonly isAuthoritative = false;

  async geocode(input: {
    location: string;
    state: string;
    pincode?: string | null;
  }): Promise<GeocodeResult> {
    const seed = `${input.state}|${input.pincode ?? ""}|${input.location}`.trim().toLowerCase();
    if (seed.replace(/\|/g, "") === "") {
      return { ok: false, reason: "No location text to geocode" };
    }
    return { ok: true, point: syntheticPoint(seed), provider: this.name };
  }

  async roadDistance(origin: GeoPoint, destination: GeoPoint): Promise<DistanceResult> {
    // Not a routed distance. Reported as straight_line on purpose.
    return {
      ok: true,
      km: Number((straightLineKm(origin, destination) * 1.3).toFixed(2)),
      method: "straight_line",
      provider: this.name,
    };
  }
}

/**
 * Used in production until a provider is chosen. Failing is the safe answer:
 * brief 6.3 says a crane with no coordinates is still saved and flagged
 * "location unverified", and brief 6.8 says distance shows as unavailable.
 */
class UnverifiedGeoProvider implements GeoProvider {
  readonly name = "none";
  readonly isAuthoritative = false;

  async geocode(): Promise<GeocodeResult> {
    return {
      ok: false,
      reason:
        "Automatic location lookup is not available yet. Drop a pin to confirm where this crane is.",
    };
  }

  async roadDistance(): Promise<DistanceResult> {
    return { ok: false, reason: "Distance lookup is not available yet." };
  }
}

const GOOGLE_GEOCODE_URL = "https://maps.googleapis.com/maps/api/geocode/json";
const GOOGLE_ROUTES_URL = "https://routes.googleapis.com/directions/v2:computeRoutes";

/** Google can return more; the screen can only compare a handful. */
const MAX_ROUTE_OPTIONS = 3;
/** Above this, the encoded primary route is re-requested at OVERVIEW quality. */
const MAX_POLYLINE_CHARS = 200_000;

interface GoogleGeocodeResponse {
  status?: string;
  error_message?: string;
  results?: Array<{
    formatted_address?: string;
    address_components?: Array<{
      long_name?: string;
      short_name?: string;
      types?: string[];
    }>;
    geometry?: { location?: { lat?: number; lng?: number } };
  }>;
}

interface GoogleRoutesResponse {
  routes?: Array<{
    distanceMeters?: number;
    duration?: string;
    /** Google's own short description, e.g. "NH 48". */
    description?: string;
    polyline?: { encodedPolyline?: string };
    legs?: Array<{
      startLocation?: { latLng?: { latitude?: number; longitude?: number } };
      endLocation?: { latLng?: { latitude?: number; longitude?: number } };
    }>;
  }>;
  error?: { code?: number; message?: string; status?: string };
}

export interface GoogleGeoProviderOptions {
  apiKey: string;
  /** Region bias and country component. Defaults to India. */
  region?: string;
  language?: string;
  timeoutMs?: number;
  /** Test seam. Defaults to the global fetch. */
  fetchImpl?: typeof fetch;
}

/**
 * The city part of a site string, for the Google city + state lookup.
 *
 * Site text often already ends in the state ("Bhuj, Gujarat"). Dropping that
 * trailing duplicate keeps the address a clean "Bhuj, Gujarat, India" instead
 * of "Bhuj, Gujarat, Gujarat, India". A single-part location is kept as-is so
 * the lookup never ends up with no place at all.
 */
function cityOnly(location: string, state: string): string {
  const parts = location
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  if (state) {
    const name = state.toLowerCase();
    while (parts.length > 1 && parts.at(-1)?.toLowerCase() === name) parts.pop();
  }
  return parts.join(", ");
}

/**
 * Google Maps: Geocoding API for addresses, Routes API for road distance.
 *
 * Both calls are bounded by a timeout because an unreachable Google is the same
 * thing as a failed lookup to the caller, and blocking a crane save on a hung
 * socket is not acceptable. The API key is sent in the query string of the
 * Geocoding call (that API's only option) and in the `X-Goog-Api-Key` header of
 * the Routes call; neither is ever put into a reason or a log line.
 */
export class GoogleGeoProvider implements GeoProvider {
  readonly name = "google";
  readonly isAuthoritative = true;

  private readonly apiKey: string;
  private readonly region: string;
  private readonly language: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: GoogleGeoProviderOptions) {
    const key = options.apiKey?.trim();
    if (!key) {
      throw new Error("GoogleGeoProvider requires an API key");
    }
    this.apiKey = key;
    this.region = options.region ?? "IN";
    this.language = options.language ?? "en";
    this.timeoutMs = options.timeoutMs ?? 8_000;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async geocode(input: {
    location: string;
    state: string;
    pincode?: string | null;
  }): Promise<GeocodeResult> {
    // The country alone is not an address; without a place there is nothing to
    // look up, and spending a call on it would only return a country centroid.
    if (!input.location || input.location.trim() === "") {
      return { ok: false, reason: "No location text to geocode" };
    }

    // Look up by city + state. The pincode is deliberately left out: a wrong or
    // stale pincode makes Google return ZERO_RESULTS for an otherwise valid
    // city, and the site text plus the state already identify the place.
    // A full country name anchors the search so "Pune" does not resolve to a
    // Pune outside India.
    const country = this.region === "IN" ? "India" : this.region;
    const state = (input.state ?? "").trim();
    const address = [cityOnly(input.location, state), state, country]
      .map((part) => (part ?? "").toString().trim())
      .filter(Boolean)
      .join(", ");

    if (!address) {
      return { ok: false, reason: "No location text to geocode" };
    }

    const params = new URLSearchParams({
      address,
      key: this.apiKey,
      language: this.language,
      region: this.region.toLowerCase(),
      components: `country:${this.region.toUpperCase()}`,
    });

    let response: Response;
    try {
      response = await this.fetchImpl(`${GOOGLE_GEOCODE_URL}?${params.toString()}`, {
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      // Never echo the URL: it carries the key.
      return { ok: false, reason: "Google geocoding could not be reached" };
    }

    if (!response.ok) {
      return { ok: false, reason: `Google geocoding returned HTTP ${response.status}` };
    }

    let body: GoogleGeocodeResponse;
    try {
      body = (await response.json()) as GoogleGeocodeResponse;
    } catch {
      return { ok: false, reason: "Google geocoding returned an unreadable response" };
    }

    if (body.status !== "OK") {
      if (body.status === "ZERO_RESULTS") {
        return { ok: false, reason: "Google could not find that address" };
      }
      // Google's own message says which restriction failed — API not enabled,
      // key restricted to other APIs, referrer used from the server. It never
      // contains the key, and it is the difference between a five-minute fix
      // and a guessing game, so it belongs in the reason.
      const detail = body.error_message?.trim().slice(0, 300);
      return {
        ok: false,
        reason: `Google geocoding failed (${body.status ?? "unknown"})${detail ? `: ${detail}` : ""}`,
      };
    }

    const location = body.results?.[0]?.geometry?.location;
    const lat = Number(location?.lat);
    const lng = Number(location?.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      return { ok: false, reason: "Google geocoding returned no usable coordinate" };
    }

    return { ok: true, point: { lat, lng }, provider: this.name };
  }

  /**
   * Coordinate → address, using the same Geocoding endpoint with `latlng=`.
   *
   * Only the pieces the crane form asks for are read: the locality for the
   * location text, the state's long and short names, and the postal code. A
   * missing piece is `null` rather than guessed.
   */
  async reverseGeocode(point: GeoPoint): Promise<ReverseGeocodeResult> {
    if (!Number.isFinite(point.lat) || !Number.isFinite(point.lng)) {
      return { ok: false, reason: "Reverse lookup needs a coordinate" };
    }

    const params = new URLSearchParams({
      latlng: `${point.lat},${point.lng}`,
      key: this.apiKey,
      language: this.language,
      region: this.region.toLowerCase(),
    });

    let response: Response;
    try {
      response = await this.fetchImpl(`${GOOGLE_GEOCODE_URL}?${params.toString()}`, {
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      // Never echo the URL: it carries the key.
      return { ok: false, reason: "Google geocoding could not be reached" };
    }

    if (!response.ok) {
      return { ok: false, reason: `Google geocoding returned HTTP ${response.status}` };
    }

    let body: GoogleGeocodeResponse;
    try {
      body = (await response.json()) as GoogleGeocodeResponse;
    } catch {
      return { ok: false, reason: "Google geocoding returned an unreadable response" };
    }

    if (body.status !== "OK") {
      if (body.status === "ZERO_RESULTS") {
        return { ok: false, reason: "Google could not find that point" };
      }
      const detail = body.error_message?.trim().slice(0, 300);
      return {
        ok: false,
        reason: `Google geocoding failed (${body.status ?? "unknown"})${detail ? `: ${detail}` : ""}`,
      };
    }

    const components = body.results?.[0]?.address_components ?? [];
    const pick = (...types: string[]) => {
      for (const type of types) {
        const component = components.find((candidate) => candidate.types?.includes(type));
        if (component?.long_name) return component;
      }
      return undefined;
    };

    const state = pick("administrative_area_level_1");
    const locality = pick("locality", "sublocality_level_1", "administrative_area_level_2");
    const postal = pick("postal_code");

    return {
      ok: true,
      provider: this.name,
      address: {
        currentLocation: locality?.long_name?.trim() || null,
        stateName: state?.long_name?.trim() || null,
        stateCode: state?.short_name?.trim() || null,
        pincode: postal?.long_name?.trim() || null,
      },
    };
  }

  async roadDistance(origin: GeoPoint, destination: GeoPoint): Promise<DistanceResult> {
    if (
      !Number.isFinite(origin.lat) ||
      !Number.isFinite(origin.lng) ||
      !Number.isFinite(destination.lat) ||
      !Number.isFinite(destination.lng)
    ) {
      return { ok: false, reason: "Both ends of the route need a coordinate" };
    }

    const body = {
      origin: { location: { latLng: { latitude: origin.lat, longitude: origin.lng } } },
      destination: {
        location: { latLng: { latitude: destination.lat, longitude: destination.lng } },
      },
      travelMode: "DRIVE",
      // Crane mobilisation is planned, not live: traffic-aware routing would
      // bill a premium for a number nobody acts on today.
      routingPreference: "TRAFFIC_UNAWARE",
      units: "METRIC",
    };

    let response: Response;
    try {
      response = await this.fetchImpl(GOOGLE_ROUTES_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Goog-Api-Key": this.apiKey,
          // computeRoutes refuses the call without an explicit field mask;
          // asking for distance only keeps the response small.
          "X-Goog-FieldMask": "routes.distanceMeters",
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      return { ok: false, reason: "Google routing could not be reached" };
    }

    if (!response.ok) {
      // Same reasoning as geocoding: Google's error body names the missing
      // enablement or restriction, and reading it costs nothing.
      let detail = "";
      try {
        const failure = (await response.json()) as GoogleRoutesResponse;
        detail = failure.error?.message?.trim().slice(0, 300) ?? "";
      } catch {
        // A non-JSON error body leaves the status as the only fact.
      }
      return {
        ok: false,
        reason: `Google routing returned HTTP ${response.status}${detail ? `: ${detail}` : ""}`,
      };
    }

    let parsed: GoogleRoutesResponse;
    try {
      parsed = (await response.json()) as GoogleRoutesResponse;
    } catch {
      return { ok: false, reason: "Google routing returned an unreadable response" };
    }

    const meters = Number(parsed.routes?.[0]?.distanceMeters);
    if (!Number.isFinite(meters) || meters <= 0) {
      return { ok: false, reason: "Google routing found no drivable route" };
    }

    return {
      ok: true,
      km: Number((meters / 1000).toFixed(2)),
      method: "road",
      provider: this.name,
    };
  }

  /**
   * Route options with geometry, for the map.
   *
   * This is the billed call: asking for `routes.polyline` and alternative routes
   * moves the request onto a higher Routes SKU, which is why the caller keeps it
   * behind `ROUTE_POLYLINE` and never uses it to populate a list.
   *
   * `polylineQuality: HIGH_QUALITY` follows the road faithfully, but Google's
   * encoded blob for a long haul can run past 200 KB per route. In that case the
   * request is repeated at `OVERVIEW`: the map is never zoomed far enough on a
   * 1,000 km route to tell the difference, and the smaller payload is the one
   * that actually arrives.
   */
  async roadRoutes(origin: RouteWaypoint, destination: RouteWaypoint): Promise<RoutesResult> {
    for (const end of [origin, destination]) {
      const usable = isPointWaypoint(end)
        ? Number.isFinite(end.lat) && Number.isFinite(end.lng)
        : end.address.trim() !== "";
      if (!usable) {
        return { ok: false, reason: "Both ends of the route need a coordinate or a place name" };
      }
    }

    const detailed = await this.requestRoutes(origin, destination, "HIGH_QUALITY");
    if (!detailed.ok) return detailed;

    const primarySize = detailed.routes[0]?.encodedPolyline?.length ?? 0;
    if (primarySize <= MAX_POLYLINE_CHARS) {
      return { ...detailed, routes: detailed.routes.slice(0, MAX_ROUTE_OPTIONS) };
    }

    const overview = await this.requestRoutes(origin, destination, "OVERVIEW");
    if (!overview.ok) return detailed; // A big shape beats no shape.
    return { ...overview, routes: overview.routes.slice(0, MAX_ROUTE_OPTIONS) };
  }

  /** One Compute Routes call at a chosen polyline quality. */
  private async requestRoutes(
    origin: RouteWaypoint,
    destination: RouteWaypoint,
    polylineQuality: "HIGH_QUALITY" | "OVERVIEW",
  ): Promise<RoutesResult> {
    const waypoint = (end: RouteWaypoint) =>
      isPointWaypoint(end)
        ? { location: { latLng: { latitude: end.lat, longitude: end.lng } } }
        : { address: end.address.trim() };
    const body = {
      origin: waypoint(origin),
      destination: waypoint(destination),
      travelMode: "DRIVE",
      // Same preference as `roadDistance`, so the list figure and the route
      // figure are planning numbers from the same table.
      routingPreference: "TRAFFIC_UNAWARE",
      computeAlternativeRoutes: true,
      polylineQuality,
      regionCode: this.region,
      languageCode: this.language,
      units: "METRIC",
    };

    let response: Response;
    try {
      response = await this.fetchImpl(GOOGLE_ROUTES_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Goog-Api-Key": this.apiKey,
          "X-Goog-FieldMask":
            "routes.distanceMeters,routes.duration,routes.description,routes.polyline.encodedPolyline,routes.legs.startLocation,routes.legs.endLocation",
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      return { ok: false, reason: "Google routing could not be reached" };
    }

    if (!response.ok) {
      let detail = "";
      try {
        const failure = (await response.json()) as GoogleRoutesResponse;
        detail = failure.error?.message?.trim().slice(0, 300) ?? "";
      } catch {
        // The status is still the useful fact when the body is unreadable.
      }
      return {
        ok: false,
        reason: `Google routing returned HTTP ${response.status}${detail ? `: ${detail}` : ""}`,
      };
    }

    let parsed: GoogleRoutesResponse;
    try {
      parsed = (await response.json()) as GoogleRoutesResponse;
    } catch {
      return { ok: false, reason: "Google routing returned an unreadable response" };
    }

    const routes: RouteOption[] = [];
    let resolvedOrigin: GeoPoint | undefined;
    let resolvedDestination: GeoPoint | undefined;
    for (const route of parsed.routes ?? []) {
      const meters = Number(route?.distanceMeters);
      const encoded = route?.polyline?.encodedPolyline?.trim();
      if (!Number.isFinite(meters) || meters <= 0 || !encoded) continue;

      // `duration` arrives as a protobuf duration string, e.g. "33000s".
      const seconds = Number((route?.duration ?? "").replace(/s$/, ""));
      const durationMin =
        Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds / 60) : null;
      const description = route?.description?.trim();
      const index = routes.length;

      if (index === 0) {
        const legs = route?.legs ?? [];
        const start = legs[0]?.startLocation?.latLng;
        const end = legs[legs.length - 1]?.endLocation?.latLng;
        if (Number.isFinite(start?.latitude) && Number.isFinite(start?.longitude)) {
          resolvedOrigin = { lat: Number(start?.latitude), lng: Number(start?.longitude) };
        }
        if (Number.isFinite(end?.latitude) && Number.isFinite(end?.longitude)) {
          resolvedDestination = { lat: Number(end?.latitude), lng: Number(end?.longitude) };
        }
      }

      routes.push({
        id: `r${index}`,
        isPrimary: index === 0,
        km: Number((meters / 1000).toFixed(2)),
        durationMin,
        via: description && description.length > 0 ? description : null,
        encodedPolyline: encoded,
      });
      if (routes.length >= MAX_ROUTE_OPTIONS) break;
    }

    if (routes.length === 0) {
      return { ok: false, reason: "Google routing found no drivable route" };
    }
    return {
      ok: true,
      routes,
      provider: this.name,
      ...(resolvedOrigin ? { origin: resolvedOrigin } : {}),
      ...(resolvedDestination ? { destination: resolvedDestination } : {}),
    };
  }
}

function buildGeoProvider(): GeoProvider {
  switch (env.geo.provider) {
    case "google":
      return new GoogleGeoProvider({
        apiKey: env.geo.googleServerApiKey ?? "",
        region: env.geo.googleRegion,
        language: env.geo.googleLanguage,
        timeoutMs: env.geo.googleTimeoutMs,
      });
    case "stub":
      return new StubGeoProvider();
    default:
      return new UnverifiedGeoProvider();
  }
}

let provider: GeoProvider | null = null;

export function getGeoProvider(): GeoProvider {
  if (!provider) {
    provider = buildGeoProvider();
  }
  return provider;
}

/** Test seam: lets a suite pin a provider without touching configuration. */
export function setGeoProvider(next: GeoProvider | null): void {
  provider = next;
}

/**
 * Geocodes, converting an out-of-bounds or failed result into a reason string.
 *
 * Never throws: brief 6.3 requires the crane to be saved even when the lookup
 * fails, so the caller gets `{ok: false}` and stores an unverified crane.
 */
export async function tryGeocode(input: {
  location: string;
  state: string;
  pincode?: string | null;
}): Promise<GeocodeResult> {
  let result: GeocodeResult;
  try {
    result = await getGeoProvider().geocode(input);
    if (result.ok && !isInsideIndia(result.point)) {
      result = { ok: false, reason: "The lookup returned a point outside India" };
    }
  } catch (err) {
    // A provider outage must not lose the vendor's data entry.
    console.error("[geo] geocode failed", err);
    result = { ok: false, reason: "Location lookup failed. Drop a pin to confirm it by hand." };
  }
  if (result.ok) return result;

  // When the provider cannot answer (no key, billing off, an outage), a town on
  // the city list still has known coordinates, so the place gets a pin anyway.
  const stateCode = toStateCode(input.state);
  const listed = stateCode ? findListedCity(stateCode, input.location) : null;
  if (listed) return { ok: true, point: listed.point, provider: "city-list" };
  return result;
}

export async function tryRoadDistance(
  origin: GeoPoint,
  destination: GeoPoint,
): Promise<DistanceResult> {
  try {
    const result = await getGeoProvider().roadDistance(origin, destination);
    if (result.ok && !isInsideIndia(destination)) {
      return { ok: false, reason: "Destination is outside India" };
    }
    return result;
  } catch (err) {
    console.error("[geo] road distance failed", err);
    return { ok: false, reason: "Distance lookup failed" };
  }
}

/**
 * Route options, never throwing.
 *
 * A provider without `roadRoutes` (the stub, the disabled provider, or a future
 * one that does not return geometry) gets a clear reason rather than a straight
 * line pretending to be a road. The caller falls back to its labelled
 * approximation and keeps the straight-line label.
 */
export async function tryRoadRoutes(
  origin: RouteWaypoint,
  destination: RouteWaypoint,
): Promise<RoutesResult> {
  const geo = getGeoProvider();
  if (!geo.roadRoutes) {
    return {
      ok: false,
      reason: "Route drawing is not available with the current map provider",
    };
  }
  try {
    // Only coordinates can be checked up front; a place name is checked on the
    // points the router resolves it to, below.
    for (const end of [origin, destination]) {
      if (isPointWaypoint(end) && !isInsideIndia(end)) {
        return { ok: false, reason: "Both ends of the route must be inside India" };
      }
    }
    const result = await geo.roadRoutes(origin, destination);
    if (
      result.ok &&
      ((result.origin && !isInsideIndia(result.origin)) ||
        (result.destination && !isInsideIndia(result.destination)))
    ) {
      return { ok: false, reason: "A place name resolved to a point outside India" };
    }
    // A silent fallback is the hardest failure to diagnose, so every refusal is
    // logged with Google's own status and message. The reason never contains
    // the API key.
    if (!result.ok) console.warn(`[geo] route unavailable: ${result.reason}`);
    return result;
  } catch (err) {
    console.error("[geo] road route failed", err);
    return { ok: false, reason: "Route lookup failed" };
  }
}

/**
 * Reverse geocodes, never throwing.
 *
 * A provider without the capability (the stub and the disabled provider) gets a
 * clear "not available" reason rather than an invented address. That keeps a
 * development pin from looking like a real street address.
 */
export async function tryReverseGeocode(point: GeoPoint): Promise<ReverseGeocodeResult> {
  const geo = getGeoProvider();
  if (!geo.reverseGeocode) {
    return {
      ok: false,
      reason: "Reverse address lookup is not available with the current map provider",
    };
  }
  try {
    const result = await geo.reverseGeocode(point);
    if (result.ok && !isInsideIndia(point)) {
      return { ok: false, reason: "The point is outside India" };
    }
    return result;
  } catch (err) {
    console.error("[geo] reverse geocode failed", err);
    return { ok: false, reason: "Reverse address lookup failed" };
  }
}