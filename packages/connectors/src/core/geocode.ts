import { z } from "zod";
import type { GeoPoint } from "../types";
import type { PoliteHttp } from "./http";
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
