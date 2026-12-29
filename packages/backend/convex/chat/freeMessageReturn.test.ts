/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { seedBillingWorkspace } from "../../tests/fixtures/autumn";
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { ActionCtx } from "../_generated/server";
import { freeCapSentinel } from "../freeTier/policy";
import { STALLED_TURN_MESSAGE } from "../inference/turnErrors";
import schema from "../schema";
import { autumnFixture } from "../../tests/fixtures/autumn";

/* What a failed reply does to the free tier's daily count. A reply that fails
   gives its message back, once. A reply that answered keeps it, and so does
   one the person stopped after the model was asked. Most tests run the real
   turn against a fake model provider and read the counts afterwards. */

/** Runs around every write a turn makes. A throw from `before` is a failed write. */
const turnWrites = vi.hoisted(() => ({
  before: (_args: object): void => {},
  after: async (_args: object): Promise<void> => {},
}));
vi.mock("/convex/inference/stream.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("../inference/stream")>();
  const runAssistantTurn: typeof original.runAssistantTurn = async (ctx, args) => {
    const runMutation: ActionCtx["runMutation"] = async (mutation, ...rest) => {
      turnWrites.before(rest[0] ?? {});
      const result = await ctx.runMutation(mutation, ...rest);
      await turnWrites.after(rest[0] ?? {});
      return result;
    };
    await original.runAssistantTurn({ ...ctx, runMutation }, args);
  };
  return { ...original, runAssistantTurn };
});

/** The write that takes a free message: the only one told the limits. */
const takesMessage = (args: object) => "dailyLimit" in args;
/** The write that saves why a reply failed. */
const savesFailure = (args: object) => "streamId" in args && "content" in args && !("assistantId" in args);

/** Makes the first write that `matches` fail the way Convex fails one that
 *  kept colliding with other people's. */
function collideOnce(matches: (args: object) => boolean) {
  let collided = false;
  turnWrites.before = (args) => {
    if (collided || !matches(args)) return;
    collided = true;
    throw new Error(
      'Documents read from or written to the "freeUsageDaily" table changed while this mutation was being run and on every subsequent retry.',
    );
  };
  return () => collided;
}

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
/** A connection that ends early, with neither a reason nor the closing line. */
const closes = () =>
  new Response(`data: ${JSON.stringify(says("Check the condenser fan."))}\n\n`, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
const givesUp = () =>
  events([says("Check the condenser fan."), { ...CHUNK, choices: [{ index: 0, delta: {}, finish_reason: "error" }] }]);

/** Asks through a form in the message box, after `text` if there is any. */
const asks = (text?: string) => {
  const input = { questions: [{ question: "Which unit is it?", type: "single", options: [{ label: "Walk-in" }, { label: "Reach-in" }] }] };
  const call = { index: 0, id: "call_1", type: "function", function: { name: "askUserQuestion", arguments: JSON.stringify(input) } };
  return events([
    ...(text ? [says(text)] : []),
    { ...CHUNK, choices: [{ index: 0, delta: { role: "assistant", tool_calls: [call] }, finish_reason: null }] },
    { ...CHUNK, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
  ]);
};
/** Looks through earlier chats first, a step of its own with a price, then answers with `then`. */
const looksBack = (then: Answer): Answer => {
  const call = { index: 0, id: "call_1", type: "function", function: { name: "searchChatHistory", arguments: '{"query":"walk-in"}' } };
  const lookup = [
    { ...CHUNK, choices: [{ index: 0, delta: { role: "assistant", tool_calls: [call] }, finish_reason: null }] },
    {
      ...CHUNK,
      choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
      usage: { prompt_tokens: 200, completion_tokens: 20, total_tokens: 220, cost: 0.002 },
    },
  ];
  let requests = 0;
  return (signal) => (requests++ === 0 ? events(lookup) : then(signal));
};
/** A connection that ends before the first word. */
const closesAtOnce = () => new Response("", { status: 200, headers: { "content-type": "text/event-stream" } });

/** Says `text`, if any, and then nothing more until the request is given up. */
const goesSilent = (text?: string) => (signal?: AbortSignal | null) => {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      signal?.addEventListener("abort", () => controller.error(signal.reason));
      if (text) controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(says(text))}\n\n`));
    },
  });
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
};

type Answer = (signal?: AbortSignal | null) => Response | Promise<Response>;

/** What billing says about Bob in the tests that turn it on. */
const ON_A_PLAN = {
  id: "bob",
  products: [{ id: "mini", status: "active" }],
  features: { usage: { type: "metered", balance: 5 } },
};

/** Serves the chat model's requests. Titles are refused and never counted, and
 *  so is the second try at an empty reply unless `repair` answers it. */
function provide(reply: Answer, repair: Answer = refuses) {
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    if (new URL(request.url).hostname === "api.useautumn.com") return autumnFixture(request, ON_A_PLAN);
    const body = JSON.parse(String(init?.body ?? "{}")) as { stream?: boolean };
    return await (body.stream === true ? reply : repair)(init?.signal);
  });
}

// One millisecond a step: a retry's turn is scheduled just past the frozen clock.
const settle = (t: T, step = 1) => t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(step));

async function send(t: T, content: string, step?: number) {
  await t.withIdentity(BOB).mutation(api.messages.sendUserMessage, { content });
  await settle(t, step);
  return await lastReply(t);
}

/** What the app sends when Bob presses Stop on the reply being written. */
async function pressStop(t: T) {
  const { threadId, _id: messageId, streamId } = await lastReply(t);
  await t
    .withIdentity(BOB)
    .mutation(api.messages.updateAssistantMessage, { threadId, messageId, streamId, content: "", status: "stopped" });
}

const lastReply = (t: T) =>
  t.run(async (ctx) => (await ctx.db.query("messages").collect()).filter((m) => m.role === "assistant").at(-1)!);

/** What Settings > Usage lists for Bob. */
const usageList = (t: T) => t.withIdentity(BOB).query(api.messages.recentUsage, {});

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
  turnWrites.before = () => {};
  turnWrites.after = async () => {};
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

  test.each([
    ["went silent", goesSilent("Check the condenser fan.")],
    ["lost its connection", closes],
    ["was given up on without a reason", givesUp],
  ])("%s partway: what it wrote stays, as cut short, and the message comes back", async (_how, breaks) => {
    const t = setup();
    provide(breaks);
    const reply = await send(t, "why is the walk-in warm", 5_000);
    expect(reply).toMatchObject({ status: "stopped", content: "Check the condenser fan." });
    expect(await used(t)).toEqual({ bob: 0, everyone: 0 });
  });

  test.each([
    ["lost its connection", closes, "stopped"],
    ["failed", breaksOff, "error"],
  ])("%s after a lookup: what the lookup used shows in Settings > Usage, and nobody is charged", async (_how, breaks, status) => {
    const t = setup();
    provide(looksBack(breaks));
    const reply = await send(t, "what did we do about the walk-in last time", 250);
    expect(reply.status).toBe(status);
    expect(await usageList(t)).toEqual([
      expect.objectContaining({ id: reply._id, usageCost: 0.002, inputTokens: 200, outputTokens: 20 }),
    ]);
    expect(await t.run((ctx) => ctx.db.query("usageCharges").collect())).toEqual([]);
    expect(await used(t)).toEqual({ bob: 0, everyone: 0 });
  });

  test("what it used is added to what its web search cost", async () => {
    const t = setup();
    await abandonedReply(t, "thinking");
    const { _id: assistantId } = await lastReply(t);
    await t.mutation(internal.usageLedger.openCharge, {
      customerId: "bob",
      idempotencyKey: "search-1",
      feature: "search",
      amount: 0,
      source: "web_search",
      assistantId,
      assistantAttempt: { kind: "standard", id: "stream-1" },
      messageCost: 0.005,
    });
    await t.mutation(internal.inference.setAssistantStats, { assistantId, streamId: "stream-1", usageCost: 0.002 });
    expect((await lastReply(t)).usageCost).toBeCloseTo(0.007);
  });

  test("with billing on, one that broke off isn't listed, because it isn't charged", async () => {
    vi.stubEnv("AUTUMN_SECRET_KEY", "am_sk_" + "test");
    vi.stubEnv("FES_WORKSPACE_BILLING", "on");
    const t = setup();
    await t.run((ctx) => seedBillingWorkspace(ctx, BOB.subject));
    provide(looksBack(closes));
    expect((await send(t, "what did we do about the walk-in last time", 250)).status).toBe("stopped");
    expect(await usageList(t)).toEqual([]);
  });

  test("went silent before its first word: it says so, and the message comes back", async () => {
    const t = setup();
    provide(goesSilent());
    const reply = await send(t, "why is the walk-in warm", 5_000);
    expect(reply).toMatchObject({ status: "error", content: STALLED_TURN_MESSAGE });
    expect(await used(t)).toEqual({ bob: 0, everyone: 0 });
  });

  test("failed while many others did: it still says why, and the message comes back", async () => {
    const t = setup();
    provide(refuses);
    const collided = collideOnce(savesFailure);
    const reply = await send(t, "why is the walk-in warm", 250);
    expect(collided()).toBe(true);
    expect(reply).toMatchObject({ status: "error", content: "AI provider error: The model is unavailable" });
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

test("a reply stopped before the model was asked anything gives its message back", async () => {
  const t = setup();
  let asked = 0;
  provide(() => {
    asked += 1;
    return answers("Check the condenser fan.")();
  });
  turnWrites.after = async (args) => {
    if (takesMessage(args)) await pressStop(t);
  };
  const reply = await send(t, "why is the walk-in warm");
  expect(reply.status).toBe("stopped");
  expect(asked).toBe(0);
  expect(await used(t)).toEqual({ bob: 0, everyone: 0 });
});

test("a reply sent while many others were is answered, and uses one message", async () => {
  const t = setup();
  provide(answers("Check the condenser fan."));
  const collided = collideOnce(takesMessage);
  expect((await send(t, "why is the walk-in warm", 250)).status).toBe("complete");
  expect(collided()).toBe(true);
  expect(await used(t)).toEqual({ bob: 1, everyone: 1 });
});

describe("a reply that keeps its message", () => {
  test.each([
    ["in the words after it", undefined, closes],
    ["before any words after it", "One question first.", closesAtOnce],
  ])("one that put a question form up and broke off %s: the form can still be answered", async (_where, before, breaks) => {
    const t = setup();
    let requests = 0;
    provide(() => (requests++ === 0 ? asks(before) : breaks()));
    const reply = await send(t, "help me find the right door gasket", 250);
    // The message box offers the form of a complete reply only (apps/v2/lib/questions.ts).
    expect(reply.status).toBe("complete");
    expect(reply.phases).toContainEqual(
      expect.objectContaining({ kind: "question", questions: [expect.objectContaining({ prompt: "Which unit is it?" })] }),
    );
    expect(await used(t)).toEqual({ bob: 1, everyone: 1 });
  });

  test("one the person stopped once the model was at work", async () => {
    const t = setup();
    provide(async (signal) => {
      await pressStop(t);
      return goesSilent("Check the condenser fan.")(signal);
    });
    expect((await send(t, "why is the walk-in warm", 1_000)).status).toBe("stopped");
    expect(await used(t)).toEqual({ bob: 1, everyone: 1 });
  });

  test("one that came back empty and was answered on the second try", async () => {
    const t = setup();
    provide(comesBackEmpty, () =>
      Response.json({ ...CHUNK, object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "Check the condenser fan." }, finish_reason: "stop" }] }),
    );
    expect(await send(t, "why is the walk-in warm")).toMatchObject({ status: "complete", content: "Check the condenser fan." });
    expect(await used(t)).toEqual({ bob: 1, everyone: 1 });
  });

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
