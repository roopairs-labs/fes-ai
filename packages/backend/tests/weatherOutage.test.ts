import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";

import { createWeatherTool, type WeatherPhasePayload } from "../convex/inference/weather";

/* Open-Meteo on a bad day, on a fake clock. The reply waits for this tool, so it
   has to end, and the words it ends with are what the model passes on. */

type Answer = () => Response | Promise<Response>;
type Step = "place" | "forecast";

const PLACE = { results: [{ name: "Fremont", country: "United States", latitude: 37.55, longitude: -121.99 }] };
const FORECAST = { timezone: "America/Los_Angeles", current: { temperature_2m: 61 } };

const gives =
  (body: object): Answer =>
  () =>
    Response.json(body);
const refuses =
  (status: number): Answer =>
  () =>
    new Response("", { status });
const silent: Answer = () => new Promise(() => {});
/* Convex's own words, plus the query, which it leaves out today. */
const drops: Answer = () => {
  throw new TypeError("error sending request for url (https://api.open-meteo.com/v1/forecast?latitude=37.55)");
};

const realFetch = globalThis.fetch;
const realWarn = console.warn;
beforeEach(() => {
  jest.useFakeTimers();
  console.warn = () => {};
});
afterEach(() => {
  jest.useRealTimers();
  globalThis.fetch = realFetch;
  console.warn = realWarn;
});

/** Asks for the weather in Fremont, or `here`. Each step gives its answers in
 *  turn, then repeats the last one. The person presses Stop after `stopAfter`
 *  seconds. Reports how it ended, when, what was asked, and whether the last
 *  request was cut off. */
async function ask(answers: Partial<Record<Step, Answer[]>>, { stopAfter = 60, here = false } = {}) {
  const plan = { place: [gives(PLACE)], forecast: [gives(FORECAST)], ...answers };
  const asked: Step[] = [];
  let last: AbortSignal | null | undefined;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    last = init?.signal;
    const step: Step = String(input).includes("geocoding") ? "place" : "forecast";
    const turn = asked.filter((one) => one === step).length;
    asked.push(step);
    return await (plan[step][turn] ?? plan[step].at(-1)!)();
  }) as typeof fetch;

  const cards: WeatherPhasePayload[] = [];
  const weather = createWeatherTool({
    defaultLocation: { timeZone: "America/Los_Angeles" },
    onResult: async (card) => void cards.push(card),
    onNoResult: async () => {},
  });
  const reply = new AbortController();
  setTimeout(() => reply.abort(), stopAfter * 1000);
  const options = { toolCallId: "call", messages: [], abortSignal: reply.signal } as never;
  let end: { told?: unknown; error?: Error & { status?: number } } | undefined;
  void Promise.resolve(weather.execute!(here ? {} : { location: "Fremont" }, options)).then(
    (told) => (end = { told }),
    (error) => (end = { error }),
  );
  const started = Date.now();
  while (!end && Date.now() - started < 60_000) {
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
    if (!end) jest.advanceTimersByTime(50);
  }
  return { ...end, seconds: (Date.now() - started) / 1000, asked, cards, cutOff: last?.aborted ?? false };
}

const SORRY = "The weather service isn't working right now.";

describe("when the weather service fails", () => {
  test.each([
    ["place", ["place"]],
    ["forecast", ["place", "forecast"]],
  ] as const)("a silent %s request is given up on after 8 seconds", async (step, asks) => {
    const { error, seconds, asked, cards, cutOff } = await ask({ [step]: [silent] });

    expect(error?.message).toStartWith(SORRY);
    expect(seconds).toBeWithin(8, 8.5);
    expect(cutOff).toBe(true);
    expect(asked).toEqual([...asks]);
    expect(cards).toEqual([]);
  });

  test.each([
    ["an error", refuses(503)],
    ["a dropped connection", drops],
  ])("%s that passes is asked again, and the card still lands", async (_case, fault) => {
    const { told, asked, cards } = await ask({ forecast: [fault, gives(FORECAST)] });

    expect(told).toMatchObject({ place: "Fremont, United States", current: { temp: 61 } });
    expect(asked).toEqual(["place", "forecast", "forecast"]);
    expect(cards).toHaveLength(1);
  });

  test("an error that stays is asked about twice, and the log keeps its status", async () => {
    const { error, asked } = await ask({ forecast: [refuses(503)] });

    expect(error?.message).toStartWith(SORRY);
    expect(error?.status).toBe(503);
    expect(asked).toEqual(["place", "forecast", "forecast"]);
  });

  test("a service that asks us to slow down isn't asked again", async () => {
    const { error, asked } = await ask({ place: [refuses(429)] });

    expect(error?.message).toStartWith(SORRY);
    expect(asked).toEqual(["place"]);
  });

  test("an answer without the weather in it counts as a failure", async () => {
    const { error } = await ask({ forecast: [gives({ timezone: "America/Los_Angeles" })] });

    expect(error?.message).toStartWith(SORRY);
  });

  test.each([
    ["the place", { place: [silent] }, false],
    ["the person's own city", { place: [silent] }, true],
    ["the forecast", { forecast: [silent] }, false],
  ])("Stop ends a silent request for %s at once", async (_case, answers, here) => {
    const { error, seconds, cards, cutOff } = await ask(answers, { stopAfter: 2, here });

    expect(error?.name).toBe("AbortError");
    expect(seconds).toBeWithin(2, 2.5);
    expect(cutOff).toBe(true);
    expect(cards).toEqual([]);
  });

  test("the link we asked, with where the person is, stays out of the error", async () => {
    const { error } = await ask({ forecast: [drops] });

    expect(error?.message).toStartWith(SORRY);
    expect(`${error?.stack} ${String(error?.cause)}`).not.toContain("latitude");
  });
});
