/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import schema from "../schema";

/* What a failed reply does to the free tier's daily count. A reply that ends
   in an error gives its message back, once. A reply that answered, or that
   the person stopped, keeps it. Every test here runs the real turn against a
   fake model provider and reads the counters afterwards. */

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

const counters = (t: T) =>
  t.run(async (ctx) =>
    Object.fromEntries((await ctx.db.query("freeUsageDaily").collect()).map((row) => [row.counter, row.count])),
  );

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
    expect(await counters(t)).toEqual({ "user:bob": 0, global: 0 });
  });

  test("cut off partway through its answer: the message comes back", async () => {
    const t = setup();
    provide(breaksOff);
    const reply = await send(t, "why is the walk-in warm");
    expect(reply.status).toBe("error");
    expect(await counters(t)).toEqual({ "user:bob": 0, global: 0 });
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
    expect(await counters(t)).toEqual({ "user:bob": 1, global: 1 });
  });
});

describe("a reply that keeps its message", () => {
  test("one that answered", async () => {
    const t = setup();
    provide(answers("Check the condenser fan."));
    const reply = await send(t, "why is the walk-in warm");
    expect(reply.status).toBe("complete");
    expect(await counters(t)).toEqual({ "user:bob": 1, global: 1 });
  });
});
