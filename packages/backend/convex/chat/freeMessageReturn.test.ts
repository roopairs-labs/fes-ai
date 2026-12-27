/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import { freeCapSentinel } from "../freeTier/policy";
import schema from "../schema";

/* What a failed reply does to the free tier's daily count. A reply that fails
   gives its message back, once. A reply that answered, or that the person
   stopped, keeps it. Most tests run the real turn against a fake model
   provider and read the counts afterwards. */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const BOB = { subject: "bob", issuer: ISSUER, tokenIdentifier: `${ISSUER}|bob` };
// Fake, split so the secret scan doesn't read it as a real key.
const DEPLOYMENT_KEY = "sk-or-" + "test-deployment";
const CHUNK = { id: "gen-1", object: "chat.completion.chunk", created: 1, model: "test/model" };

function setup() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  return t;
}
type T = ReturnType<typeof setup>;

function events(chunks: object[]): Response {
  const body = `${chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("")}data: [DONE]\n\n`;
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}
const says = (content: string) => ({
  ...CHUNK,
  choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: null }],
});
const ends = { ...CHUNK, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] };

const answers = (text: string) => () => events([says(text), ends]);
const refuses = () =>
  Response.json({ error: { code: 400, message: "The model is unavailable" } }, { status: 400 });
const breaksOff = () =>
  events([says("Check the condenser fan."), { error: { code: 502, message: "Upstream disconnected" } }]);
const comesBackEmpty = () => events([ends]);

/** Serves the chat model's requests; titles are refused and never counted. */
function provide(reply: () => Response) {
  vi.stubGlobal("fetch", async (_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as { stream?: boolean };
    return body.stream === true ? reply() : refuses();
  });
}

// One millisecond a step: a retry's turn is scheduled just past the frozen clock.
const settle = (t: T) => t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(1));

async function send(t: T, content: string) {
  await t.withIdentity(BOB).mutation(api.messages.sendUserMessage, { content });
  await settle(t);
  return await lastReply(t);
}

const lastReply = (t: T) =>
  t.run(async (ctx) => (await ctx.db.query("messages").collect()).filter((m) => m.role === "assistant").at(-1)!);

/** How many of today's messages Bob has used, and how many everyone has. */
const used = (t: T) =>
  t.run(async (ctx) => {
    const rows = await ctx.db.query("freeUsageDaily").collect();
    const count = (counter: string) => rows.find((row) => row.counter === counter)?.count ?? 0;
    return { bob: count("user:bob"), everyone: count("global") };
  });

/** A reply whose turn took a message and then went quiet: what the watchdog
 *  finds when the server dies partway. */
async function abandonedReply(t: T, status: "thinking" | "stopped") {
  const now = Date.now();
  await t.mutation(internal.freeTier.usage.claimFreeMessage, {
    userId: "bob",
    streamId: "stream-1",
    now,
    dailyLimit: 3,
    globalDailyLimit: 100,
  });
  await t.run(async (ctx) => {
    const threadId = await ctx.db.insert("threads", { userId: "bob", title: "Walk-in", createdAt: now, updatedAt: now });
    await ctx.db.insert("messages", {
      threadId,
      userId: "bob",
      role: "assistant",
      content: "",
      status,
      streamId: "stream-1",
      createdAt: now,
      updatedAt: now,
      heartbeatAt: now,
    });
  });
}

// Load the turn's module graph once, outside any timer pump.
beforeAll(async () => {
  const entries = ["/convex/messages.ts", "/convex/inference.ts", "/convex/membership/turnAccess.ts"];
  await Promise.all(entries.map((path) => modules[path]!()));
}, 120_000);

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("FES_ACCESS_MODE", "public");
  vi.stubEnv("OPENROUTER_API_KEY", DEPLOYMENT_KEY);
  vi.stubEnv("FES_FREE_DAILY_LIMIT", "3");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("a reply that fails", () => {
  test("refused by the provider: the message comes back to both counts", async () => {
    const t = setup();
    provide(refuses);
    const reply = await send(t, "why is the walk-in warm");
    expect(reply.status).toBe("error");
    expect(await used(t)).toEqual({ bob: 0, everyone: 0 });
  });

  test("cut off partway through its answer: the message comes back", async () => {
    const t = setup();
    provide(breaksOff);
    const reply = await send(t, "why is the walk-in warm");
    expect(reply.status).toBe("error");
    expect(await used(t)).toEqual({ bob: 0, everyone: 0 });
  });

  test("came back empty: the message comes back though the reply reads as finished", async () => {
    const t = setup();
    provide(comesBackEmpty);
    const reply = await send(t, "why is the walk-in warm");
    expect(reply.status).toBe("complete");
    expect(await used(t)).toEqual({ bob: 0, everyone: 0 });
  });

  test("the server died partway: the watchdog gives the message back, once", async () => {
    const t = setup();
    await abandonedReply(t, "thinking");
    expect(await used(t)).toEqual({ bob: 1, everyone: 1 });
    vi.advanceTimersByTime(4 * 60_000);
    await t.mutation(internal.streamWatchdog.sweepStuckAssistantTurns, {});
    expect((await lastReply(t)).status).toBe("error");
    expect(await used(t)).toEqual({ bob: 0, everyone: 0 });
    // The turn's own failure, arriving late, has nothing left to give back.
    await t.mutation(internal.streamWatchdog.failTurnForStream, { streamId: "stream-1", content: "late" });
    expect(await used(t)).toEqual({ bob: 0, everyone: 0 });
  });

  test("a day's worth comes back at most, so failing forever still ends", async () => {
    const t = setup();
    provide(refuses);
    for (let i = 0; i < 3; i++) await send(t, "why is the walk-in warm");
    expect(await used(t)).toEqual({ bob: 0, everyone: 0 });
    for (let i = 0; i < 3; i++) await send(t, "why is the walk-in warm");
    expect(await used(t)).toEqual({ bob: 3, everyone: 3 });
    expect((await send(t, "why is the walk-in warm")).content).toBe(freeCapSentinel("user"));
  });

  test("a retry that answers uses one message in all", async () => {
    const t = setup();
    provide(refuses);
    const failed = await send(t, "why is the walk-in warm");
    provide(answers("Check the condenser fan."));
    await t
      .withIdentity(BOB)
      .mutation(api.messages.resetAssistantMessage, { threadId: failed.threadId, messageId: failed._id });
    await settle(t);
    expect(await lastReply(t)).toMatchObject({ status: "complete", content: "Check the condenser fan." });
    expect(await used(t)).toEqual({ bob: 1, everyone: 1 });
  });
});

describe("a reply that keeps its message", () => {
  test("one the person stopped, even when it then fails", async () => {
    const t = setup();
    await abandonedReply(t, "stopped");
    await t.mutation(internal.streamWatchdog.failTurnForStream, { streamId: "stream-1", content: "late" });
    expect((await lastReply(t)).status).toBe("stopped");
    expect(await used(t)).toEqual({ bob: 1, everyone: 1 });
  });

  test("one that answered", async () => {
    const t = setup();
    provide(answers("Check the condenser fan."));
    const reply = await send(t, "why is the walk-in warm");
    expect(reply.status).toBe("complete");
    expect(await used(t)).toEqual({ bob: 1, everyone: 1 });
  });
});
