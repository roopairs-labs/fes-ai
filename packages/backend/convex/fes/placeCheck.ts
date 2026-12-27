import { readJsonCapped } from "../inference/urlSafety";

/* "I'm in Buffalo, NY 11211": 11211 is Brooklyn, 290 miles away. The model
   used to search the ZIP silently (QA prompt 10). When a lookup carries both
   a ZIP and a city, resolve the two and, if they are clearly different
   places, hand the model a question for the user instead of results. One
   free geocoder (Open-Meteo, no key, the one the weather tool uses) answers
   both. Any failure means "no conflict": this check can never block a
   search on its own. */

const GEOCODE_URL = "https://geocoding-api.open-meteo.com/v1/search";
/** Beyond this, a city and a ZIP are different places for a service call. */
export const CONFLICT_MILES = 50;
const TIMEOUT_MS = 3_000;

const STATES: Record<string, string> = {
  AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California",
  CO: "Colorado", CT: "Connecticut", DE: "Delaware", DC: "District of Columbia",
  FL: "Florida", GA: "Georgia", HI: "Hawaii", ID: "Idaho", IL: "Illinois",
  IN: "Indiana", IA: "Iowa", KS: "Kansas", KY: "Kentucky", LA: "Louisiana",
  ME: "Maine", MD: "Maryland", MA: "Massachusetts", MI: "Michigan",
  MN: "Minnesota", MS: "Mississippi", MO: "Missouri", MT: "Montana",
  NE: "Nebraska", NV: "Nevada", NH: "New Hampshire", NJ: "New Jersey",
  NM: "New Mexico", NY: "New York", NC: "North Carolina", ND: "North Dakota",
  OH: "Ohio", OK: "Oklahoma", OR: "Oregon", PA: "Pennsylvania",
  RI: "Rhode Island", SC: "South Carolina", SD: "South Dakota",
  TN: "Tennessee", TX: "Texas", UT: "Utah", VT: "Vermont", VA: "Virginia",
  WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming",
  PR: "Puerto Rico",
};
const ABBREVIATIONS = Object.fromEntries(
  Object.entries(STATES).map(([abbr, name]) => [name.toLowerCase(), abbr]),
);

type GeoRow = {
  name?: string;
  admin1?: string;
  latitude: number;
  longitude: number;
  postcodes?: string[];
};

type Point = { label: string; state: string | null; lat: number; lng: number; postcodes: string[] };

export type PlaceGeoDeps = { fetch?: typeof fetch; timeoutMs?: number };

export type PlaceCheck =
  | { conflict: false }
  | { conflict: true; zip: string; zipLabel: string; place: string; placeLabel: string; miles: number };

export async function checkPlaceConflict(
  { zip, place }: { zip: string; place: string },
  deps: PlaceGeoDeps = {},
): Promise<PlaceCheck> {
  try {
    const { city, state } = parsePlace(place);
    if (!city) return { conflict: false };
    const [zipRows, cityRows] = await Promise.all([
      search(zip, deps),
      search(city, deps),
    ]);
    const zipPoint = toPoint(zipRows[0]);
    if (!zipPoint) return { conflict: false };
    /* "Washington 98101" names the state. */
    const namesState = zipPoint.state !== null && abbreviation(place) === zipPoint.state;
    if (namesState || placeGap(place, zipPoint.label) === 0) return { conflict: false };
    /* Many cities share a name. One near the ZIP is enough to agree; if none
       is, ask about the geocoder's best match. */
    const cities = cityRows
      .filter((row) => !state || abbreviation(row.admin1) === state)
      .flatMap((row) => toPoint(row) ?? []);
    const agrees = (point: Point) =>
      point.postcodes.includes(zip) || milesBetween(zipPoint, point) <= CONFLICT_MILES;
    const [cityPoint] = cities;
    if (!cityPoint || cities.some(agrees)) return { conflict: false };
    return {
      conflict: true,
      zip,
      zipLabel: zipPoint.label,
      place,
      placeLabel: cityPoint.label,
      miles: Math.round(milesBetween(zipPoint, cityPoint)),
    };
  } catch {
    return { conflict: false };
  }
}

/** The one city-vs-ZIP gate the directory tools and the manufacturer locator
 *  run before searching. Returns the question for the model when a ZIP and a
 *  city are clearly different places, else null (also on a geocoder failure). */
export async function placeConflictNotice(
  input: { zip?: unknown; place?: unknown },
  deps: PlaceGeoDeps = {},
): Promise<string | null> {
  if (typeof input.zip !== "string" || typeof input.place !== "string") return null;
  const check = await checkPlaceConflict({ zip: input.zip, place: input.place }, deps);
  return check.conflict ? conflictForModel(check) : null;
}

export function conflictForModel(check: Extract<PlaceCheck, { conflict: true }>): string {
  return [
    `Location conflict: ZIP ${check.zip} is in ${check.zipLabel}, about ${check.miles} miles from ${check.placeLabel}.`,
    "Nothing was searched. Ask the user which location they mean (one short question naming both) before searching, and don't show or suggest companies until they answer.",
  ].join("\n");
}

/** How close two "City, ST" names read without a map: 0 is the same city, 1 the
 *  same state, 2 neither. */
export function placeGap(from: string, to: string): 0 | 1 | 2 {
  const [here, there] = [parsePlace(from), parsePlace(to)];
  const sameState = here.state === there.state;
  if (cityKey(here.city) === cityKey(there.city) && (sameState || !here.state)) return 0;
  return here.state && sameState ? 1 : 2;
}

/** "Saint Louis" and "St. Louis" are one city. */
function cityKey(city: string): string {
  const short: Record<string, string> = { saint: "st", fort: "ft", mount: "mt" };
  return city.toLowerCase().replace(/\./g, "").replace(/\b(saint|fort|mount)\b/g, (word) => short[word] ?? word);
}

/** The state a "City, ST" names, if it names one. */
export function placeState(place: string): string | undefined {
  return parsePlace(place).state ?? undefined;
}

/** "Houston, Texas, USA" is "Houston, TX". */
export function tidyPlace(place: string): string {
  return parsePlace(place).text;
}

export function stateName(state: string): string {
  return STATES[state] ?? state;
}

/** The state is the last part that names one, and the city is the part before it:
 *  "Georgetown, Washington, DC" is in DC, not Washington. */
function parsePlace(place: string): { city: string; state: string | null; text: string } {
  const parts = place.split(",").map((part) => part.trim());
  for (let i = parts.length - 1; i > 0; i -= 1) {
    const state = abbreviation((parts[i] ?? "").replace(/\s+\d{5}(-\d{4})?$/, "").replace(/\./g, "").trim());
    if (state) return { city: parts[i - 1] ?? "", state, text: [...parts.slice(0, i), state].join(", ") };
  }
  return { city: parts[0] ?? "", state: null, text: place };
}

/** A state's two letters, from its name or the letters themselves. */
export function abbreviation(state: string | undefined): string | null {
  const letters = state?.toUpperCase() ?? "";
  return STATES[letters] ? letters : (ABBREVIATIONS[letters.toLowerCase()] ?? null);
}

function toPoint(row: GeoRow | undefined): Point | null {
  if (!row || typeof row.latitude !== "number" || typeof row.longitude !== "number") return null;
  const state = abbreviation(row.admin1);
  return {
    label: [row.name, state ?? row.admin1].filter(Boolean).join(", "),
    state,
    lat: row.latitude,
    lng: row.longitude,
    postcodes: row.postcodes ?? [],
  };
}

async function search(name: string, deps: PlaceGeoDeps): Promise<GeoRow[]> {
  const doFetch = deps.fetch ?? fetch;
  const url = `${GEOCODE_URL}?name=${encodeURIComponent(name)}&count=10&language=en&format=json&countryCode=US`;
  const response = await doFetch(url, { signal: AbortSignal.timeout(deps.timeoutMs ?? TIMEOUT_MS) });
  if (!response.ok) return [];
  const data = (await readJsonCapped(response)) as { results?: GeoRow[] };
  return data.results ?? [];
}

function milesBetween(a: Point, b: Point): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 3958.8 * 2 * Math.asin(Math.sqrt(h));
}
