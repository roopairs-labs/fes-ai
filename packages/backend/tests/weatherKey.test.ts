import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";

import { checkPlaceConflict } from "../convex/fes/placeCheck";
import { createWeatherTool } from "../convex/inference/weather";

/* Open-Meteo's paid plan has its own servers, and they take our key in the link.
   So a link is never repeated: not to the model, in an error or in the log. */

// Fake. The characters show that it is encoded.
const KEY = "made up&key=1";
const IN_LINK = "made%20up%26key%3D1";

const PLACE = { results: [{ name: "Fremont", admin1: "California", latitude: 37.55, longitude: -121.99 }] };
const FORECAST = { timezone: "America/Los_Angeles", current: { temperature_2m: 61 } };

const LEVELS = ["log", "info", "warn", "error"] as const;
const realFetch = globalThis.fetch;
const realKey = process.env.OPEN_METEO_API_KEY;
let asked: string[] = [];
let logs: { mock: { calls: unknown[][] }; mockRestore: () => void }[] = [];
/** What Open-Meteo does, when it doesn't answer. */
let fault: ((link: string) => Response) | null = null;

beforeEach(() => {
  asked = [];
  fault = null;
  logs = LEVELS.map((level) => spyOn(console, level).mockImplementation(() => {}));
  globalThis.fetch = (async (input: string | URL | Request) => {
    const link = String(input);
    asked.push(link);
    return fault ? fault(link) : Response.json(link.includes("geocoding") ? PLACE : FORECAST);
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  for (const log of logs) log.mockRestore();
  if (realKey === undefined) delete process.env.OPEN_METEO_API_KEY;
  else process.env.OPEN_METEO_API_KEY = realKey;
});

const askWeather = async () => {
  const weather = createWeatherTool({ defaultLocation: {}, onResult: async () => {}, onNoResult: async () => {} });
  return await weather.execute!({ location: "Fremont" }, { toolCallId: "call", messages: [] } as never);
};
const checkPlace = () => checkPlaceConflict({ zip: "94538", place: "Fremont, CA" });

/** The links without what they ask for: the server, the path and the key. */
const servers = () =>
  asked.map((link) => {
    const { origin, pathname, searchParams } = new URL(link);
    return [origin + pathname, searchParams.get("apikey")];
  });

/** Everything an error holds, its cause included. */
const inside = (error: unknown): string =>
  error instanceof Error
    ? [error.stack, error.message, JSON.stringify(error), inside(error.cause)].join(" ")
    : String(error);

describe("with a key", () => {
  beforeEach(() => {
    process.env.OPEN_METEO_API_KEY = KEY;
  });

  test("the weather comes from the paid servers", async () => {
    await askWeather();
    expect(servers()).toEqual([
      ["https://customer-geocoding-api.open-meteo.com/v1/search", KEY],
      ["https://customer-api.open-meteo.com/v1/forecast", KEY],
    ]);
  });

  test("so does the check of a city against a ZIP", async () => {
    await checkPlace();
    const paid = ["https://customer-geocoding-api.open-meteo.com/v1/search", KEY];
    expect(servers()).toEqual([paid, paid]);
  });

  test.each([
    ["answers", null],
    ["refuses the key", () => Response.json({ error: true, reason: `Invalid API key ${KEY}` }, { status: 401 })],
    ["is down", () => new Response("", { status: 503 })],
    [
      "can't be reached",
      (link: string) => {
        throw new TypeError(`error sending request for url (${link})`, { cause: new Error(link) });
      },
    ],
    ["sends something else", (link: string) => new Response(`<p>${link}</p>`)],
  ])("it stays out of the answer, the error and the log when Open-Meteo %s", async (_what, does) => {
    fault = does;
    const answers = [await askWeather().then(JSON.stringify, inside), await checkPlace().then(JSON.stringify, inside)];
    const told = [...answers, ...logs.flatMap(({ mock }) => mock.calls.flat().map(inside))].join("\n");
    expect(asked.every((link) => link.includes(IN_LINK))).toBe(true);
    for (const form of [KEY, IN_LINK, "apikey"]) expect(told).not.toContain(form);
  });
});

test.each([
  ["no key", undefined],
  ["an empty key", " "],
])("with %s, the free servers are asked as before", async (_what, key) => {
  if (key === undefined) delete process.env.OPEN_METEO_API_KEY;
  else process.env.OPEN_METEO_API_KEY = key;
  await askWeather();
  await checkPlace();
  const search = "https://geocoding-api.open-meteo.com/v1/search?name=";
  expect(asked[0]).toBe(`${search}Fremont&count=1&language=en&format=json`);
  expect(asked[1]).toStartWith("https://api.open-meteo.com/v1/forecast?latitude=37.55&longitude=-121.99&current=");
  expect(asked.slice(2)).toEqual(
    ["94538", "Fremont"].map((name) => `${search}${name}&count=10&language=en&format=json&countryCode=US`),
  );
  expect(asked.join()).not.toContain("apikey");
});
