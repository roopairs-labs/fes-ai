import { z } from "zod";
import type { GeoPoint } from "../types";
import type { PoliteHttp } from "./http";
import { SourceHttpError } from "./errors";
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
  return async (zip) => parseZippopotam(await http.json(zippopotamUrl(zip)));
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

/** A city lookup returns every ZIP in the city. The first one stands in for the city. */
export function parseZippopotamPlace(data: unknown): PlaceZip {
  const place = parseWith("zippopotam", ZippopotamPlace, data).places[0]!;
  return {
    zip: place["post code"],
    point: { lat: Number(place.latitude), lng: Number(place.longitude) },
  };
}

/** "Fresno, CA" style lookup through the polite client. A 404 means no such city. */
export function zippopotamPlaceGeocoder(http: PoliteHttp): PlaceGeocoder {
  return async (city, state) => {
    try {
      return parseZippopotamPlace(await http.json(zippopotamPlaceUrl(city, state)));
    } catch (error) {
      if (error instanceof SourceHttpError && error.status === 404) return null;
      throw error;
    }
  };
}
