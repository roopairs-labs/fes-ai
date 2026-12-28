import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { checkPlaceConflict, splitZip } from "../convex/fes/placeCheck";
import { createWeatherTool, type WeatherPhasePayload } from "../convex/inference/weather";

/* "Weather in Fremont, CA 94538": Open-Meteo knows the city and the ZIP, and has
   nothing for the two together. A stand-in with its real answers, Dec 28, 2026. */

const US = "United States";
const at = (name: string, admin1: string, latitude: number, longitude: number, postcodes: string[] = []) => ({
  name,
  admin1,
  country: US,
  latitude,
  longitude,
  postcodes,
});
const FREMONT = at("Fremont", "California", 37.548, -121.989, ["94536", "94537", "94538"]);
const HOUSTON = at("Houston", "Texas", 29.763, -95.363, ["77001", "77002"]);
const NEW_YORK = at("New York", "New York", 40.714, -74.006, ["10001", "10115"]);
const WASHINGTON = at("Washington D.C.", "District of Columbia", 38.895, -77.036, ["20001"]);

const FOUND: Record<string, object[]> = {
  "Fremont, CA": [FREMONT],
  Fremont: [FREMONT, at("Fremont", "Nebraska", 41.433, -96.498)],
  "94538": [FREMONT],
  Houston: [HOUSTON],
  "77002": [HOUSTON],
  "10115": [NEW_YORK],
  "20001": [WASHINGTON],
  Washington: [WASHINGTON],
  "11211": [at("Brooklyn", "New York", 40.65, -73.95, ["11211"])],
  Buffalo: [at("Buffalo", "New York", 42.886, -78.878)],
  "San Diego": [at("San Diego", "California", 32.716, -117.161)],
  Berlin: [at("Berlin", "New Hampshire", 44.469, -71.185)],
  "New York": [NEW_YORK],
  Tokyo: [{ name: "Tokyo", admin1: "Tokyo", country: "Japan", latitude: 35.69, longitude: 139.69 }],
  Singapore: [{ name: "Singapore", country: "Singapore", latitude: 1.29, longitude: 103.85 }],
  Perth: [{ name: "Perth", admin1: "Western Australia", country: "Australia", latitude: -31.95, longitude: 115.86 }],
};
const FORECAST = { timezone: "UTC", current: { temperature_2m: 61 } };

const realFetch = globalThis.fetch;
let asked: string[] = [];
const network = (async (input: string | URL | Request) => {
  const url = new URL(String(input));
  const name = url.searchParams.get("name");
  if (name === null) return Response.json(FORECAST);
  asked.push(name);
  return Response.json({ results: FOUND[name] });
}) as typeof fetch;
beforeEach(() => {
  asked = [];
  globalThis.fetch = network;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** Asks for the weather there; returns the card, if one came, and what the model is told. */
async function weatherIn(location: string) {
  const cards: WeatherPhasePayload[] = [];
  let dropped = 0;
  const weather = createWeatherTool({
    defaultLocation: {},
    onResult: async (card) => void cards.push(card),
    onNoResult: async () => void (dropped += 1),
  });
  const told = await weather.execute!({ location }, { toolCallId: "call", messages: [] } as never);
  expect(cards.length + dropped).toBe(1);
  return { card: cards[0], told: told as { place?: string; error?: string } };
}

describe("a place with its ZIP", () => {
  test.each([
    ["Fremont, CA 94538", "Fremont, California, United States"],
    ["Fremont CA 94538", "Fremont, California, United States"],
    ["Fremont, California 94538-1234", "Fremont, California, United States"],
    ["Fremont 94538", "Fremont, California, United States"],
    ["123 Main St, Fremont, CA 94538, USA", "Fremont, California, United States"],
    ["CA 94538", "Fremont, California, United States"],
    ["94538-1234", "Fremont, California, United States"],
    ["Houston, TX 77002", "Houston, Texas, United States"],
    ["Washington DC 20001", "Washington D.C., District of Columbia, United States"],
    /* Not in the geocoder, and in the ZIP's own state. */
    ["Irvington District, CA 94538", "Fremont, California, United States"],
  ])("%s is %s", async (location, place) => {
    const { card, told } = await weatherIn(location);
    expect(card?.place).toBe(place);
    expect(told.place).toBe(place);
  });

  test.each([
    ["Buffalo, NY 11211", "ZIP 11211 is in Brooklyn, NY", "Buffalo, NY"],
    ["Buffalo NY 11211", "ZIP 11211 is in Brooklyn, NY", "Buffalo, NY"],
    ["San Diego, CA 94538", "ZIP 94538 is in Fremont, CA", "San Diego, CA"],
    ["Houston, CA 77002", "ZIP 77002 is in Houston, TX", "Houston, CA"],
    ["TX 94538", "ZIP 94538 is in Fremont, CA", "TX"],
    ["Berlin 10115", "ZIP 10115 is in New York, NY", "Berlin"],
    ["Nowhere 94538", "ZIP 94538 is in Fremont, CA", "Nowhere"],
  ])("%s is a question, not a guess", async (location, zipIsIn, named) => {
    const { card, told } = await weatherIn(location);
    expect(card).toBeUndefined();
    expect(told.error).toStartWith(`${zipIsIn}, which doesn't match "${named}". Ask the user`);
  });

  test.each(["Fremont, CA 00000", "10115 Berlin", "Nowhere", "Suite 12345 Fremont"])(
    "%s isn't found, as before",
    async (location) => {
      const { card, told } = await weatherIn(location);
      expect(card).toBeUndefined();
      expect(told.error).toBe(`I couldn't find a place called "${location}".`);
    },
  );

  test("the ZIP is only looked up when the whole name isn't found", async () => {
    await weatherIn("Fremont, CA");
    await weatherIn("94538");
    expect(asked).toEqual(["Fremont, CA", "94538"]);
  });
});

test.each([
  ["New York", "New York, New York, United States"],
  ["Perth", "Perth, Western Australia, Australia"],
  ["Tokyo", "Tokyo, Japan"],
  ["Singapore", "Singapore, Singapore"],
])("%s is shown as %s", async (location, place) => {
  expect((await weatherIn(location)).card?.place).toBe(place);
});

test.each([
  ["Fremont, CA 94538", "Fremont, CA", "94538"],
  ["Fremont CA", "Fremont, CA", null],
  ["Port Washington 11050", "Port Washington", "11050"],
  ["94538", "", "94538"],
  ["", "", null],
])("%p is %p and %p", (text, place, zip) => {
  expect(splitZip(text)).toEqual({ place, zip });
});

/* The directory's check had the same gap: with the ZIP in the place too, or no
   comma, it looked for a city by that whole name, found none and let it pass. */
test.each(["Buffalo, NY 11211", "Buffalo 11211", "Buffalo NY 11211", "Buffalo NY"])(
  "the directory asks about ZIP 11211 with %s",
  async (place) => {
    const check = await checkPlaceConflict({ zip: "11211", place }, { fetch: network });
    expect(check).toMatchObject({ conflict: true, zipLabel: "Brooklyn, NY", placeLabel: "Buffalo, NY" });
  },
);
