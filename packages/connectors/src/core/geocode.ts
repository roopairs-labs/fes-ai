import { z } from "zod";
import type { GeoPoint } from "../types";
import type { PoliteHttp } from "./http";
import { SourceHttpError } from "./errors";
import { distanceMiles } from "./geo";
import { parseWith } from "./parse";

export type ZipGeocoder = (zip: string) => Promise<GeoPoint | null>;

export function zippopotamUrl(zip: string): string {
  return `https://api.zippopotam.us/us/${encodeURIComponent(zip)}`;
}

const Zippopotam = z.object({
  places: z.array(z.object({ latitude: z.string(), longitude: z.string() })).min(1),
});

export function parseZippopotam(data: unknown): GeoPoint {
  const place = parseWith("zippopotam", Zippopotam, data).places[0]!;
  return { lat: Number(place.latitude), lng: Number(place.longitude) };
}

/** Default ZIP centroid lookup through the same polite client. Callers can inject their own. */
export function zippopotamGeocoder(http: PoliteHttp): ZipGeocoder {
  return async (zip) => {
    const data = await lookUp(http, zippopotamUrl(zip));
    return data === null ? null : parseZippopotam(data);
  };
}

/** Zippopotam answers 404 for a ZIP or city it does not know. */
async function lookUp(http: PoliteHttp, url: string): Promise<unknown> {
  try {
    return await http.json(url);
  } catch (error) {
    if (error instanceof SourceHttpError && error.status === 404) return null;
    throw error;
  }
}

export type PlaceZip = { zip: string; point: GeoPoint };
export type PlaceGeocoder = (city: string, state: string) => Promise<PlaceZip | null>;

export function zippopotamPlaceUrl(city: string, state: string): string {
  return `https://api.zippopotam.us/us/${encodeURIComponent(state.toLowerCase())}/${encodeURIComponent(city.toLowerCase())}`;
}

const ZippopotamPlace = z.object({
  places: z
    .array(z.object({ "post code": z.string(), latitude: z.string(), longitude: z.string() }))
    .min(1),
});

/** A city lookup returns every ZIP in the city. The one nearest their middle stands in for the city. */
export function parseZippopotamPlace(data: unknown): PlaceZip {
  const listed = parseWith("zippopotam", ZippopotamPlace, data).places.map((place) => ({
    zip: place["post code"],
    point: { lat: Number(place.latitude), lng: Number(place.longitude) },
  }));
  /* ZIPs with no area of their own share one stand-in position, often far out, so each counts once. */
  const places = [...new Map(listed.map((place) => [`${place.point.lat},${place.point.lng}`, place])).values()];
  const middle = {
    lat: median(places.map(({ point }) => point.lat)),
    lng: median(places.map(({ point }) => point.lng)),
  };
  return places.reduce((best, place) =>
    distanceMiles(place.point, middle) < distanceMiles(best.point, middle) ? place : best,
  );
}

function median(values: number[]): number {
  return values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)]!;
}

/** "Fresno, CA" style lookup through the polite client: the city as typed, then spelled out. */
export function zippopotamPlaceGeocoder(http: PoliteHttp): PlaceGeocoder {
  return async (city, state) => {
    for (const name of new Set([city.toLowerCase(), spelledOut(city)])) {
      const data = await lookUp(http, zippopotamPlaceUrl(name, state));
      if (data !== null) return parseZippopotamPlace(data);
    }
    return null;
  };
}

const SHORT_WORDS: Readonly<Record<string, string>> = { st: "saint", ste: "sainte", ft: "fort", mt: "mount" };

/** "St. Louis" as "saint louis", the way Zippopotam lists it. */
function spelledOut(city: string): string {
  return city
    .toLowerCase()
    .replace(/\b(st|ste|ft|mt)\b\.?\s*/g, (_, word: string) => `${SHORT_WORDS[word]} `)
    .trim();
}
