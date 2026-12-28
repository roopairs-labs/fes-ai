import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import {
  createWeatherTool,
  type DefaultLocation,
  type WeatherPhasePayload,
} from "../convex/inference/weather";

/* "What's the weather here?" The card names a city only when it is showing
   that city's weather. Open-Meteo is a stand-in with one temperature per place. */

const PLACES = [
  { name: "San Diego", latitude: 32.7157, longitude: -117.1611, timezone: "America/Los_Angeles", temp: 71 },
  { name: "Los Angeles", latitude: 34.0522, longitude: -118.2437, timezone: "America/Los_Angeles", temp: 84 },
  { name: "Denver", latitude: 39.7392, longitude: -104.9847, timezone: "America/Denver", temp: 40 },
];
const SAN_DIEGO = { latitude: 32.7157, longitude: -117.1611 };

const realFetch = globalThis.fetch;
beforeEach(() => {
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    const asked = url.searchParams;
    if (url.hostname.startsWith("geocoding")) {
      const place = PLACES.find((known) => known.name === asked.get("name"));
      return Response.json({ results: place ? [{ ...place, country: "United States" }] : [] });
    }
    const place = PLACES.find((known) => String(known.latitude) === asked.get("latitude"));
    return Response.json({ timezone: place?.timezone, current: { temperature_2m: place?.temp } });
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** Asks for the weather; returns the card and what the model is told. */
async function ask(defaultLocation: DefaultLocation, location?: string) {
  const cards: WeatherPhasePayload[] = [];
  const weather = createWeatherTool({
    defaultLocation,
    onResult: async (card) => void cards.push(card),
    onNoResult: async () => {},
  });
  const told = await weather.execute!({ location }, { toolCallId: "call", messages: [] } as never);
  return { card: cards[0], told: told as { place: string } };
}

describe("weather here", () => {
  test("at a saved exact location, no city is named", async () => {
    const { card, told } = await ask({ ...SAN_DIEGO, timeZone: "America/Los_Angeles" });

    expect(card).toMatchObject({ ...SAN_DIEGO, approximate: false, current: { temp: 71 } });
    expect(card.place).toBeUndefined();
    expect(told.place).toContain("saved exact location");
    expect(JSON.stringify(told)).not.toContain("Los Angeles");
  });

  test("the exact spot is for the card, and the model isn't told it", async () => {
    const { card, told } = await ask({ ...SAN_DIEGO, timeZone: "America/Los_Angeles" });

    expect(card).toMatchObject(SAN_DIEGO);
    expect(JSON.stringify(told)).not.toMatch(/32\.7|117\.1/);
  });

  test("with only a timezone, it is that timezone's city, marked approximate", async () => {
    const { card, told } = await ask({ timeZone: "America/Los_Angeles" });

    expect(card).toMatchObject({ place: "Los Angeles, United States", approximate: true, current: { temp: 84 } });
    expect(told.place).toContain("approximate");
  });

  test("a place asked for by name keeps its name, whatever is saved", async () => {
    const { card, told } = await ask({ ...SAN_DIEGO, timeZone: "America/Los_Angeles" }, "Denver");

    expect(card).toMatchObject({ place: "Denver, United States", approximate: false, current: { temp: 40 } });
    expect(told.place).toBe("Denver, United States");
  });
});
