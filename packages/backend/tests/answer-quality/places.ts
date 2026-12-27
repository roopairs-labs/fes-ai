import type { PlaceGeoDeps } from "../../convex/fes/placeCheck";

/* The geocoder rows behind the questions that give a city and a ZIP, in
   Open-Meteo's shape. A place that isn't here comes back empty, which the
   app reads as "no conflict". */

type Row = { name: string; admin1: string; latitude: number; longitude: number };

const ROWS: Record<string, Row[]> = {
  "11211": [{ name: "Brooklyn", admin1: "New York", latitude: 40.713, longitude: -73.953 }],
  Buffalo: [
    { name: "Buffalo", admin1: "New York", latitude: 42.886, longitude: -78.878 },
    { name: "Buffalo", admin1: "Minnesota", latitude: 45.172, longitude: -93.875 },
  ],
  "94539": [{ name: "Fremont", admin1: "California", latitude: 37.516, longitude: -121.912 }],
  "97209": [{ name: "Portland", admin1: "Oregon", latitude: 45.527, longitude: -122.686 }],
  "04101": [{ name: "Portland", admin1: "Maine", latitude: 43.661, longitude: -70.255 }],
  "64106": [{ name: "Kansas City", admin1: "Missouri", latitude: 39.105, longitude: -94.569 }],
  Fremont: [{ name: "Fremont", admin1: "California", latitude: 37.548, longitude: -121.989 }],
  Portland: [
    { name: "Portland", admin1: "Oregon", latitude: 45.523, longitude: -122.676 },
    { name: "Portland", admin1: "Maine", latitude: 43.661, longitude: -70.255 },
  ],
  "Kansas City": [
    { name: "Kansas City", admin1: "Missouri", latitude: 39.1, longitude: -94.578 },
    { name: "Kansas City", admin1: "Kansas", latitude: 39.114, longitude: -94.627 },
  ],
};

export const recordedGeocoder: PlaceGeoDeps = {
  fetch: (async (url: string) =>
    Response.json({ results: ROWS[new URL(url).searchParams.get("name") ?? ""] ?? [] })) as unknown as typeof fetch,
};
