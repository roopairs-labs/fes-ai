/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import schema from "../schema";

/* When a question about the weather shows a card. The real turn runs against a
   fake model and a fake Open-Meteo. */

const modules = import.meta.glob("/convex/**/*.ts");
const BOB = { subject: "bob", issuer: "https://test.fes.ai", tokenIdentifier: "https://test.fes.ai|bob" };
const DAY = 24 * 60 * 60 * 1000;
const PLACES = [
  { name: "Fremont", admin1: "California", latitude: 37.548, longitude: -121.989 },
  { name: "Houston", admin1: "Texas", latitude: 29.763, longitude: -95.363 },
];
const FREMONT = "Fremont, California";
const HOUSTON = "Houston, Texas";

type Lookup = { location?: string; display?: boolean };

/** One step of the model's reply: its tool calls, or the closing words. */
function modelStep(calls: Lookup[] = []) {
  const delta = calls.length
    ? {
        role: "assistant",
        tool_calls: calls.map((input, index) => ({
          index,
          id: `call_${index}`,
          type: "function",
          function: { name: "getWeather", arguments: JSON.stringify(input) },
        })),
      }
    : { role: "assistant", content: "It stays dry." };
  const events = [
    { index: 0, delta },
    { index: 0, delta: {}, finish_reason: calls.length ? "tool_calls" : "stop" },
  ].map((choice) => {
    const chunk = { id: "gen-1", object: "chat.completion.chunk", created: 1, model: "test/model", choices: [choice] };
    return `data: ${JSON.stringify(chunk)}\n\n`;
  });
  return new Response(`${events.join("")}data: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
}

/** Open-Meteo's answer: a place by its name, or a week from today. */
function openMeteo({ searchParams }: URL) {
  const name = searchParams.get("name");
  if (name !== null) return Response.json({ results: PLACES.filter((place) => name.startsWith(place.name)) });
  const days = Array.from({ length: 7 }, (_, day) => new Date(Date.now() + day * DAY).toISOString().slice(0, 10));
  return Response.json({
    timezone: "UTC",
    current: { time: `${days[0]}T09:00`, temperature_2m: 61 },
    daily: {
      time: days,
      weather_code: days.map(() => 1),
      temperature_2m_max: days.map(() => 70),
      temperature_2m_min: days.map(() => 50),
    },
  });
}

/** Bob's chat. Each question is answered with these lookups; `ask` returns the
 *  places on the cards that reply shows. */
function chat() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  let threadId: Id<"threads"> | undefined;
  return async (...lookups: Lookup[]) => {
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.hostname.endsWith("open-meteo.com")) return openMeteo(url);
      const { stream, messages } = JSON.parse(String(init?.body ?? "{}"));
      // The other model requests (a title for the chat) are not what is tested.
      if (!stream) return Response.json({}, { status: 400 });
      return modelStep(messages.at(-1).role === "tool" ? [] : lookups);
    });
    const sent = await t.withIdentity(BOB).mutation(api.messages.sendUserMessage, {
      content: "What's the weather?",
      ...(threadId ? { threadId } : {}),
    });
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(20));
    const reply = (await t.run((ctx) => ctx.db.get(sent.assistantId)))!;
    threadId = reply.threadId;
    expect(reply).toMatchObject({ status: "complete", content: "It stays dry." });
    return (reply.phases ?? []).flatMap((phase) => (phase.kind === "weather" ? [phase.place] : []));
  };
}

// Load the turn's module graph once, before the fake clock starts.
beforeAll(async () => {
  await Promise.all(["/convex/messages.ts", "/convex/inference.ts"].map((path) => modules[path]!()));
}, 120_000);
beforeEach(() => {
  // Noon: run across midnight UTC, the next question sees a new week and gets a new card.
  vi.useFakeTimers({ now: new Date("2026-12-29T12:00:00Z") });
  // Fake, split so the secret scan doesn't read it as a real key.
  vi.stubEnv("OPENROUTER_API_KEY", "sk-or-" + "test-deployment");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

test("the first question about a place shows its card, even when the model asks for none", async () => {
  const ask = chat();
  expect(await ask({ location: "Fremont, CA", display: false })).toEqual([FREMONT]);
});

test("a follow-up about that place adds no second card, and another place gets its own", async () => {
  const ask = chat();
  await ask({ location: "Fremont, CA" });
  expect(await ask({ location: "Fremont, CA" })).toEqual([]);
  expect(await ask({ location: "Houston", display: false })).toEqual([HOUSTON]);
  expect(await ask({ location: "Fremont", display: false })).toEqual([]);
});

test("asking to see the card again shows it", async () => {
  const ask = chat();
  await ask({ location: "Fremont, CA" });
  expect(await ask({ location: "Fremont, CA", display: true })).toEqual([FREMONT]);
});

test("the next day the forecast has moved on, so it gets a new card", async () => {
  const ask = chat();
  await ask({ location: "Fremont, CA" });
  vi.advanceTimersByTime(DAY);
  expect(await ask({ location: "Fremont, CA" })).toEqual([FREMONT]);
});

test("one reply never shows the same card twice", async () => {
  const ask = chat();
  const fremont = { location: "Fremont, CA", display: true };
  const cards = await ask(fremont, { location: "Houston" }, fremont);
  expect(cards.sort()).toEqual([FREMONT, HOUSTON]);
});
