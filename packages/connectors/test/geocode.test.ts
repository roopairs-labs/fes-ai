import { describe, expect, test } from "bun:test";
import { parseZippopotamPlace, zippopotamGeocoder, zippopotamPlaceGeocoder } from "../src/core/geocode";
import { PoliteHttp } from "../src/core/http";
import { createConnectorClient, InvalidQueryError } from "../src/search";

/* Zippopotam spells cities out ("Saint Louis") and answers 404 with {} for a place it does not
   know: 00000, "st. louis" and "st louis" did, and "saint louis" did not, on 2026-12-27. */

const PLACES: Record<string, { "post code": string; latitude: string; longitude: string }> = {
  "/us/63101": { "post code": "63101", latitude: "38.6346", longitude: "-90.1913" },
  "/us/mo/saint louis": { "post code": "63101", latitude: "38.6346", longitude: "-90.1913" },
  "/us/fl/port saint lucie": { "post code": "34952", latitude: "27.2889", longitude: "-80.298" },
  "/us/tx/fort worth": { "post code": "76102", latitude: "32.7582", longitude: "-97.328" },
  "/us/ny/mount vernon": { "post code": "10550", latitude: "40.9079", longitude: "-73.8379" },
  "/us/mi/sault sainte marie": { "post code": "49783", latitude: "46.4151", longitude: "-84.2854" },
};

function zippopotam() {
  const asked: string[] = [];
  const http = new PoliteHttp({
    sleep: async () => undefined,
    transport: async (raw) => {
      const path = decodeURIComponent(new URL(raw).pathname);
      if (path === "/robots.txt") return new Response("", { status: 404 });
      asked.push(path);
      const place = PLACES[path];
      return place ? Response.json({ places: [place] }) : new Response("{}", { status: 404 });
    },
  });
  return { http, asked };
}

describe("a ZIP nobody has", () => {
  test("is not found, rather than a failed lookup", async () => {
    const { http } = zippopotam();
    expect(await zippopotamGeocoder(http)("00000")).toBeNull();
    expect(await zippopotamGeocoder(http)("63101")).toEqual({ lat: 38.6346, lng: -90.1913 });
  });

  test("tells the caller of search which ZIP could not be located", async () => {
    const { http } = zippopotam();
    const search = createConnectorClient({ http, connectors: [] }).search({ zip: "00000" });
    await expect(search).rejects.toThrow(InvalidQueryError);
    await expect(search).rejects.toThrow("ZIP 00000 could not be located");
  });
});

describe("a city written short", () => {
  const cases: Array<[city: string, state: string, zip: string]> = [
    ["St. Louis", "MO", "63101"],
    ["st louis", "MO", "63101"],
    ["Port St. Lucie", "FL", "34952"],
    ["Ft. Worth", "TX", "76102"],
    ["Mt Vernon", "NY", "10550"],
    ["Sault Ste. Marie", "MI", "49783"],
  ];
  for (const [city, state, zip] of cases) {
    test(`${city}, ${state} is found under its full name`, async () => {
      const { http } = zippopotam();
      expect((await zippopotamPlaceGeocoder(http)(city, state))?.zip).toBe(zip);
    });
  }

  test("is asked as typed first, and a full name is asked once", async () => {
    const { http, asked } = zippopotam();
    await zippopotamPlaceGeocoder(http)("St. Louis", "MO");
    expect(asked).toEqual(["/us/mo/st. louis", "/us/mo/saint louis"]);
    expect(await zippopotamPlaceGeocoder(http)("Nowhere", "MO")).toBeNull();
    expect(asked).toHaveLength(3);
  });
});

test("a city is placed at the ZIP nearest its middle, not at the first one listed", () => {
  /* The first entry is the live one for New York on 2026-12-27, 17 miles east of Times Square.
     The others are made up, around Manhattan. */
  const places = [
    { "post code": "10000", latitude: "40.7069", longitude: "-73.6731" },
    { "post code": "10001", latitude: "40.7500", longitude: "-73.9970" },
    { "post code": "10003", latitude: "40.7320", longitude: "-73.9890" },
    { "post code": "10016", latitude: "40.7450", longitude: "-73.9780" },
    { "post code": "10024", latitude: "40.7980", longitude: "-73.9740" },
  ];
  expect(parseZippopotamPlace({ places })).toEqual({ zip: "10016", point: { lat: 40.745, lng: -73.978 } });
});

test("ZIPs that share one stand-in position count once towards the middle", () => {
  /* Seven of San Francisco's 76 as they were on 2026-12-27. 43 of the 76 share the first position,
     which is in the ocean. */
  const places = [
    { "post code": "94101", latitude: "37.7848", longitude: "-122.7278" },
    { "post code": "94102", latitude: "37.7813", longitude: "-122.4167" },
    { "post code": "94103", latitude: "37.7725", longitude: "-122.4147" },
    { "post code": "94110", latitude: "37.7509", longitude: "-122.4153" },
    { "post code": "94119", latitude: "37.7848", longitude: "-122.7278" },
    { "post code": "94120", latitude: "37.7848", longitude: "-122.7278" },
    { "post code": "94125", latitude: "37.7848", longitude: "-122.7278" },
  ];
  expect(parseZippopotamPlace({ places }).zip).toBe("94102");
});
