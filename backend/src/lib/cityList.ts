import { INDIAN_CITIES } from "./indianCities";
import { STATES } from "./referenceData";
import type { GeoPoint } from "./geo";
import { INDIAN_CITY_DISTRICTS } from "./indianCityDistricts";

/**
 * The crane "City" field is a choice from INDIAN_CITIES within the chosen
 * state. A listed town carries its own coordinates, so a crane always gets a
 * map pin even when the geocoder is down.
 */

export interface ListedCity {
  name: string;
  stateCode: string;
  point: GeoPoint;
}

/**
 * Old or common spellings that people still type, mapped to the list's name.
 * Only used to match typed text (bulk upload, older cranes); the dropdown shows
 * the list's names.
 */
const ALIASES: Record<string, string> = {
  bangalore: "Bengaluru",
  gurgaon: "Gurugram",
  vizag: "Visakhapatnam",
  cochin: "Kochi",
  mangalore: "Mangaluru",
  bellary: "Ballari",
  hospet: "Hosapete",
  tuticorin: "Thoothukudi",
  paradip: "Paradip Garh",
  paradeep: "Paradip Garh",
  pokhran: "Pokaran",
  bombay: "Mumbai",
  calcutta: "Kolkata",
  madras: "Chennai",
  trivandrum: "Thiruvananthapuram",
  calicut: "Kozhikode",
  pondicherry: "Puducherry",
  mysore: "Mysuru",
  belgaum: "Belagavi",
  hubli: "Hubballi",
  gulbarga: "Kalaburagi",
  allahabad: "Prayagraj",
  tumakuru: "Tumkur",
  panaji: "Panjim",
  vasco: "Vasco da Gama",
  margao: "Madgaon",
};

function normalise(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

const byState = new Map<string, ListedCity[]>();
const byKey = new Map<string, ListedCity>();
for (const [stateCode, name, lat, lng] of INDIAN_CITIES) {
  const city: ListedCity = { name, stateCode, point: { lat, lng } };
  const list = byState.get(stateCode) ?? [];
  list.push(city);
  byState.set(stateCode, list);
  byKey.set(`${stateCode}|${normalise(name)}`, city);
}

/** Town names for one state, in alphabetical order. */
export function cityNamesForState(stateCode: string): string[] {
  return (byState.get(stateCode) ?? []).map((city) => city.name);
}

/** A state's listed towns with the district each is in (null where unknown), for suggestions. */
export function citiesWithDistricts(stateCode: string): { name: string; district: string | null }[] {
  return (byState.get(stateCode) ?? []).map((city) => ({
    name: city.name,
    district: INDIAN_CITY_DISTRICTS[`${stateCode}|${city.name}`] ?? null,
  }));
}

/**
 * The listed town a typed name means, within that state, or null.
 * Matching ignores case, accents and punctuation, accepts the old spellings in
 * ALIASES, and reads only the part before a comma ("Kurnool, Andhra Pradesh").
 */
export function findListedCity(stateCode: string, text: string | null | undefined): ListedCity | null {
  if (!text) return null;
  const key = normalise(text.split(",")[0] ?? "");
  if (!key) return null;
  const direct = byKey.get(`${stateCode}|${key}`);
  if (direct) return direct;
  const alias = ALIASES[key];
  return alias ? (byKey.get(`${stateCode}|${normalise(alias)}`) ?? null) : null;
}

const stateCodeByName = new Map(STATES.map((state) => [normalise(state.name), state.code]));

/** A state code, or a state's name, as our state code; null when unknown. */
export function toStateCode(stateCodeOrName: string | null | undefined): string | null {
  if (!stateCodeOrName) return null;
  const text = stateCodeOrName.trim();
  if (byState.has(text.toUpperCase())) return text.toUpperCase();
  return stateCodeByName.get(normalise(text)) ?? null;
}

/**
 * The listed town closest to a point, for pins read from a map link: within
 * one state, or anywhere when the state is not known (null).
 * geo.ts imports this file, so the distance is worked out here rather than with
 * its straightLineKm; a flat approximation is enough to pick the nearest town.
 */
export function nearestListedCity(stateCode: string | null, point: GeoPoint): ListedCity | null {
  const cosLat = Math.cos((point.lat * Math.PI) / 180);
  const candidates = stateCode ? (byState.get(stateCode) ?? []) : [...byState.values()].flat();
  let best: ListedCity | null = null;
  let bestScore = Infinity;
  for (const city of candidates) {
    const dLat = city.point.lat - point.lat;
    const dLng = (city.point.lng - point.lng) * cosLat;
    const score = dLat * dLat + dLng * dLng;
    if (score < bestScore) {
      best = city;
      bestScore = score;
    }
  }
  return best;
}
