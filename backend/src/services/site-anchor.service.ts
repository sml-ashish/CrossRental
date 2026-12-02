import { prisma } from "../lib/database";
import {
  getGeoProvider,
  isInsideIndia,
  tryGeocode,
  type GeoPoint,
} from "../lib/geo";

/**
 * The job-site point used anywhere a distance is needed.
 *
 * The RFQ may have a confirmed pin; if not, the configured geocoder may know the
 * city. When neither is available, the last resort is real fleet data: a crane
 * recorded in the same city/state, or a small gazetteer of known city centres.
 * Nothing here writes to the RFQ — an estimate for a read must never become a
 * "confirmed" pin — and every fallback is marked approximate so callers keep
 * the label honest.
 */

export interface SiteAnchorRfq {
  siteLocation: string;
  siteStateCode: string;
  siteLatitude: unknown;
  siteLongitude: unknown;
  /** Callers name the state relation differently; both carry the state name. */
  site?: { name: string };
  siteState?: { name: string };
}

export interface SiteAnchor {
  point: GeoPoint;
  /** True when the point came from city/state rather than a confirmed pin. */
  approximate: boolean;
}

/**
 * Known city centres, used only when neither the RFQ pin nor the geocoder can
 * place the site. These are real places, never hashes of the location text: a
 * synthetic coordinate would make distance sorting look precise while being
 * meaningless.
 */
const CITY_ANCHORS: Record<string, GeoPoint> = {
  "MH|PUNE": { lat: 18.5204, lng: 73.8567 },
  "MH|MUMBAI": { lat: 19.076, lng: 72.8777 },
  "MH|NAVI MUMBAI": { lat: 19.033, lng: 73.0297 },
  "MH|PANVEL": { lat: 18.9894, lng: 73.1175 },
  "GJ|AHMEDABAD": { lat: 23.0225, lng: 72.5714 },
  "GJ|VADODARA": { lat: 22.3072, lng: 73.1812 },
  "GJ|SURAT": { lat: 21.1702, lng: 72.8311 },
  "GJ|RAJKOT": { lat: 22.3039, lng: 70.8022 },
  "GJ|MUNDRA": { lat: 22.848, lng: 69.735 },
  "GJ|JAMNAGAR": { lat: 22.4707, lng: 70.0577 },
  "GJ|KANDLA": { lat: 23.008, lng: 70.217 },
  "TG|HYDERABAD": { lat: 17.385, lng: 78.4867 },
  "KA|BENGALURU": { lat: 12.9716, lng: 77.5946 },
  "KA|MYSURU": { lat: 12.2958, lng: 76.6394 },
  "TN|CHENNAI": { lat: 13.0827, lng: 80.2707 },
  "TN|COIMBATORE": { lat: 11.0168, lng: 76.9558 },
  "WB|KOLKATA": { lat: 22.5726, lng: 88.3639 },
  "WB|HALDIA": { lat: 22.0667, lng: 88.0698 },
  "KL|KOCHI": { lat: 9.9312, lng: 76.2673 },
  "MP|INDORE": { lat: 22.7196, lng: 75.8577 },
  "RJ|UDAIPUR": { lat: 24.5854, lng: 73.7125 },
  "PB|LUDHIANA": { lat: 30.901, lng: 75.8573 },
  "AS|GUWAHATI": { lat: 26.1445, lng: 91.7362 },
  "OD|BHUBANESWAR": { lat: 20.2961, lng: 85.8245 },
  "CG|RAIPUR": { lat: 21.2514, lng: 81.6296 },
  "JH|JAMSHEDPUR": { lat: 22.8046, lng: 86.2029 },
  "AP|KURNOOL": { lat: 15.8281, lng: 78.0373 },
  "DL|DELHI": { lat: 28.6139, lng: 77.209 },
  "UP|NOIDA": { lat: 28.5355, lng: 77.391 },
  "HR|GURGAON": { lat: 28.4595, lng: 77.0266 },
};

const STATE_CODES: Record<string, string> = {
  "andhra pradesh": "AP",
  assam: "AS",
  chhattisgarh: "CG",
  delhi: "DL",
  gujarat: "GJ",
  haryana: "HR",
  jharkhand: "JH",
  karnataka: "KA",
  kerala: "KL",
  "madhya pradesh": "MP",
  maharashtra: "MH",
  odisha: "OD",
  punjab: "PB",
  rajasthan: "RJ",
  "tamil nadu": "TN",
  telangana: "TG",
  "uttar pradesh": "UP",
  "west bengal": "WB",
};

const CITY_ALIASES: Record<string, string> = {
  bangalore: "bengaluru",
  baroda: "vadodara",
  "navi mumbai": "mumbai",
};

function num(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function normalisePlace(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function stateNameOf(rfq: SiteAnchorRfq): string {
  return rfq.site?.name ?? rfq.siteState?.name ?? "";
}

function stateCodeFor(rfq: SiteAnchorRfq): string | null {
  const code = rfq.siteStateCode?.trim().toUpperCase();
  return code || STATE_CODES[normalisePlace(stateNameOf(rfq))] || null;
}

/** "Pune Yard" is Pune; "Vijay sales pune Pimpri godown" is not a city anchor. */
function matchesCity(location: string, city: string): boolean {
  const place = normalisePlace(location);
  return place === city || place.startsWith(`${city} `) || place.endsWith(` ${city}`);
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 0) return 0;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2
    : (sorted[middle] ?? 0);
}

/**
 * An approximate site anchor from cranes whose recorded location and state
 * match the RFQ's city. Their coordinates are real fleet data, unlike a hash of
 * the city name, so the estimate stays tied to actual places.
 */
async function craneCityAnchor(rfq: SiteAnchorRfq): Promise<GeoPoint | null> {
  const city = normalisePlace(rfq.siteLocation);
  if (!city) return null;

  const stateCode = stateCodeFor(rfq);
  const stateName = normalisePlace(stateNameOf(rfq));
  const rows = (await prisma.crane.findMany({
    where: {
      isActive: true,
      latitude: { not: null },
      longitude: { not: null },
    },
    select: {
      currentLocation: true,
      stateCode: true,
      latitude: true,
      longitude: true,
    },
  })) as Array<{
    currentLocation: string;
    stateCode: string;
    latitude: unknown;
    longitude: unknown;
  }>;

  const matched = rows.filter((row) => {
    const place = normalisePlace(row.currentLocation);
    if (!matchesCity(place, city)) return false;
    if (stateCode && row.stateCode.trim().toUpperCase() === stateCode) return true;
    // Legacy rows can carry a wrong state code while the location text still
    // names the state, e.g. "Vadodara, Gujarat".
    return stateName.length > 0 && place.includes(stateName);
  });

  const lats = matched
    .map((row) => num(row.latitude))
    .filter((value): value is number => value !== null);
  const lngs = matched
    .map((row) => num(row.longitude))
    .filter((value): value is number => value !== null);
  if (lats.length === 0 || lngs.length === 0) return null;
  return { lat: median(lats), lng: median(lngs) };
}

function gazetteerAnchor(rfq: SiteAnchorRfq): GeoPoint | null {
  const stateCode = stateCodeFor(rfq);
  if (!stateCode) return null;
  const city = normalisePlace(rfq.siteLocation);
  const key = CITY_ALIASES[city] ?? city;
  return CITY_ANCHORS[`${stateCode}|${key.toUpperCase()}`] ?? null;
}

/** Resolve in order: confirmed pin, provider geocode, real city anchor. */
export async function resolveSiteAnchor(rfq: SiteAnchorRfq): Promise<SiteAnchor | null> {
  const storedLat = num(rfq.siteLatitude);
  const storedLng = num(rfq.siteLongitude);
  if (storedLat !== null && storedLng !== null) {
    const point = { lat: storedLat, lng: storedLng };
    if (isInsideIndia(point)) return { point, approximate: false };
  }

  // A stub invents coordinates. Only a real provider may place the city; its
  // failure is expected (for example, Google without billing) and falls through.
  if (getGeoProvider().isAuthoritative) {
    const city = await tryGeocode({
      location: rfq.siteLocation,
      state: stateNameOf(rfq),
    });
    if (city.ok && isInsideIndia(city.point)) {
      return { point: city.point, approximate: false };
    }
  }

  const fallback = (await craneCityAnchor(rfq)) ?? gazetteerAnchor(rfq);
  return fallback && isInsideIndia(fallback) ? { point: fallback, approximate: true } : null;
}
