/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import schema from "../schema";

/* The composer refuses to send while a chat is compacting, so a compaction
   must always end. It runs in an action, which Convex runs at most once and
   never retries. */

const modules = import.meta.glob("/convex/**/*.ts");
const CHAT_COMPLETIONS = "https://openrouter.ai/api/v1/chat/completions";
const BOB = { subject: "bob", tokenIdentifier: "test|bob" };
const MINUTE = 60_000;

// Waits use real time, and a busy CI machine can take seconds to load the backend.
vi.setConfig({ testTimeout: 30_000 });
const eventually = (check: () => unknown) => vi.waitFor(check, { timeout: 10_000 });

function setup() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  return t;
}
type T = ReturnType<typeof setup>;

/** A chat long enough to compact on its own. */
async function longChat(t: T): Promise<Id<"threads">> {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const threadId = await ctx.db.insert("threads", {
      userId: "bob",
      title: "Walk-in cooler",
      titleStatus: "ready",
      createdAt: now - 10_000,
      updatedAt: now - 10_000,
    });
    await ctx.db.insert("messages", {
      threadId,
      userId: "bob",
      role: "user",
      content: "walk-in cooler readings ".repeat(25_000),
      createdAt: now - 5_000,
      updatedAt: now - 5_000,
    });
    await ctx.db.insert("messages", {
      threadId,
      userId: "bob",
      role: "assistant",
      content: "Checking the cooler.",
      status: "complete",
      createdAt: now - 4_000,
      updatedAt: now - 4_000,
    });
    return threadId;
  });
}

function summaryReply(text = "The walk-in is at 50F."): Response {
  return Response.json({
    id: "gen-1",
    object: "chat.completion",
    created: 1,
    model: "test/model",
    choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }],
    usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110, cost: 0.001 },
  });
}

/** Answers the summary request with `answer`. Counts the requests it saw. */
function stubModel(answer: (init?: RequestInit) => Promise<Response>) {
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) !== CHAT_COMPLETIONS) return new Response("not expected", { status: 400 });
    return await answer(init);
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

/** A run that died: it never answers and ignores being cancelled. */
const neverSettles = () => new Promise<Response>(() => {});

const start = (t: T, threadId: Id<"threads">) =>
  t.mutation(internal.compaction.maybeScheduleCompaction, { threadId, customerId: "bob" });
const threadRow = (t: T, threadId: Id<"threads">) => t.run((ctx) => ctx.db.get(threadId));
const summaries = (t: T) => t.run((ctx) => ctx.db.query("threadCompaction").collect());

/** A summary the test hands over when it wants to. */
function heldSummary() {
  let release!: (reply: Response) => void;
  const reply = new Promise<Response>((resolve) => (release = resolve));
  return { answer: () => reply, release: () => release(summaryReply()) };
}

const messageRows = (t: T, threadId: Id<"threads">) =>
  t.run((ctx) =>
    ctx.db.query("messages").withIndex("by_thread_created_at", (q) => q.eq("threadId", threadId)).collect(),
  );

async function lockChat(t: T, threadId: Id<"threads">) {
  const rows = await messageRows(t, threadId);
  await t.withIdentity(BOB).mutation(api.lockedThreads.lockThread, {
    threadId,
    lock: { version: 1, salt: "salt", iterations: 1, passwordWrapped: "iv.key", recoveryWrapped: "iv.key" },
    lockedTitle: "iv.title",
    bodies: rows.map((row) => ({ messageId: row._id, content: "iv.sealed", updatedAt: row.updatedAt })),
  });
}

/** What the composer reads to decide whether Send works. */
async function shownStatus(t: T, threadId: Id<"threads">) {
  const thread = await t.withIdentity(BOB).query(api.threads.getForCurrentUser, { threadId });
  return thread?.compactionStatus;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("FES_ACCESS_MODE", "public");
  vi.stubEnv("OPENROUTER_API_KEY", "sk-or-" + "test-deployment");
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("a compaction always ends", () => {
  test("a run that dies gives the chat back within minutes", async () => {
    const t = setup();
    const threadId = await longChat(t);
    const fetch = stubModel(neverSettles);
    expect(await start(t, threadId)).toEqual({ scheduled: true });
    await eventually(() => expect(fetch).toHaveBeenCalled());
    expect((await threadRow(t, threadId))?.compactionStatus).toBe("compacting");

    await vi.advanceTimersByTimeAsync(6 * MINUTE);
    await eventually(async () => expect((await threadRow(t, threadId))?.compactionStatus).toBe("idle"));
  });

  test("the summary request has a time limit", async () => {
    const t = setup();
    const threadId = await longChat(t);
    const limits = vi.spyOn(AbortSignal, "timeout");
    let signal: AbortSignal | null | undefined;
    const fetch = stubModel(async (init) => {
      signal = init?.signal;
      return summaryReply();
    });
    await start(t, threadId);
    await eventually(() => expect(fetch).toHaveBeenCalled());
    await eventually(async () => expect((await threadRow(t, threadId))?.compactionStatus).toBe("ready"));

    expect(signal).toBeInstanceOf(AbortSignal);
    expect(limits.mock.calls.flat().some((ms) => ms > 0 && ms < 5 * MINUTE)).toBe(true);
  });

  test("a chat left stuck by an earlier release can send and compact again", async () => {
    const t = setup();
    const threadId = await longChat(t);
    await t.run((ctx) =>
      ctx.db.patch(threadId, { compactionStatus: "compacting", compactionUpdatedAt: Date.now() - 24 * 60 * MINUTE }),
    );
    expect(await shownStatus(t, threadId)).toBe("idle");
    stubModel(async () => summaryReply());
    expect(await t.withIdentity(BOB).action(api.compaction.compactThread, { threadId })).toEqual({ started: true });
    await eventually(async () => expect((await threadRow(t, threadId))?.compactionStatus).toBe("ready"));
  });

  test("a chat left stuck by an earlier release is summarized again on its own", async () => {
    const t = setup();
    const threadId = await longChat(t);
    await t.run((ctx) =>
      ctx.db.patch(threadId, { compactionStatus: "compacting", compactionUpdatedAt: Date.now() - 24 * 60 * MINUTE }),
    );
    stubModel(async () => summaryReply());
    expect(await start(t, threadId)).toEqual({ scheduled: true });
    await eventually(async () => expect((await threadRow(t, threadId))?.compactionStatus).toBe("ready"));
  });

  test("the follow-up check for one run doesn't end the next one", async () => {
    const t = setup();
    const threadId = await longChat(t);
    const refused = stubModel(async () => new Response("no", { status: 400 }));
    await start(t, threadId);
    await eventually(() => expect(refused).toHaveBeenCalled());
    await eventually(async () => expect((await threadRow(t, threadId))?.compactionStatus).toBe("idle"));

    await vi.advanceTimersByTimeAsync(3 * MINUTE);
    const second = stubModel(neverSettles);
    expect(await start(t, threadId)).toEqual({ scheduled: true });
    await eventually(() => expect(second).toHaveBeenCalled());
    // Past the first run's check, before the second run's.
    await vi.advanceTimersByTimeAsync(3 * MINUTE);
    expect((await threadRow(t, threadId))?.compactionStatus).toBe("compacting");
    await vi.advanceTimersByTimeAsync(3 * MINUTE);
    await eventually(async () => expect((await threadRow(t, threadId))?.compactionStatus).toBe("idle"));
  });

  test("a run that finishes after its chat was given back leaves the next run alone", async () => {
    const t = setup();
    const threadId = await longChat(t);
    const late = heldSummary();
    const first = stubModel(late.answer);
    await start(t, threadId);
    await eventually(() => expect(first).toHaveBeenCalled());
    await vi.advanceTimersByTimeAsync(6 * MINUTE);
    await eventually(async () => expect((await threadRow(t, threadId))?.compactionStatus).toBe("idle"));

    const second = stubModel(neverSettles);
    expect(await start(t, threadId)).toEqual({ scheduled: true });
    await eventually(() => expect(second).toHaveBeenCalled());
    late.release();
    await eventually(async () => expect((await threadRow(t, threadId))?.compactionCost).toBeGreaterThan(0));
    expect((await threadRow(t, threadId))?.compactionStatus).toBe("compacting");
    expect(await summaries(t)).toEqual([]);
  });

  test("a run that starts after its chat was given back makes no model call", async () => {
    const t = setup();
    const threadId = await longChat(t);
    const fetch = stubModel(async () => summaryReply());
    const startedAt = Date.now() - 6 * MINUTE;
    await t.run((ctx) => ctx.db.patch(threadId, { compactionStatus: "compacting", compactionUpdatedAt: Date.now() }));
    await t.action(internal.compaction.runCompaction, { threadId, customerId: "bob", startedAt });
    expect(fetch).not.toHaveBeenCalled();
    expect((await threadRow(t, threadId))?.compactionStatus).toBe("compacting");
  });

  test("a run the previous release scheduled still saves its summary", async () => {
    const t = setup();
    const threadId = await longChat(t);
    stubModel(async () => summaryReply());
    await t.run((ctx) => ctx.db.patch(threadId, { compactionStatus: "compacting", compactionUpdatedAt: Date.now() }));
    await t.action(internal.compaction.runCompaction, { threadId, customerId: "bob" });
    expect((await threadRow(t, threadId))?.compactionStatus).toBe("ready");
    expect((await summaries(t)).map((row) => row.summary)).toEqual(["The walk-in is at 50F."]);
  });

  test("a running compaction still shows as running and isn't started twice", async () => {
    const t = setup();
    const threadId = await longChat(t);
    const fetch = stubModel(neverSettles);
    await start(t, threadId);
    await eventually(() => expect(fetch).toHaveBeenCalled());
    expect(await shownStatus(t, threadId)).toBe("compacting");
    expect(await start(t, threadId)).toEqual({ scheduled: false });
    expect(await t.withIdentity(BOB).action(api.compaction.compactThread, { threadId })).toEqual({ started: false });
  });

  test("the follow-up check leaves a finished compaction alone", async () => {
    const t = setup();
    const threadId = await longChat(t);
    stubModel(async () => summaryReply());
    await start(t, threadId);
    await eventually(async () => expect((await threadRow(t, threadId))?.compactionStatus).toBe("ready"));
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await threadRow(t, threadId))?.compactionStatus).toBe("ready");
    expect((await summaries(t)).map((row) => row.summary)).toEqual(["The walk-in is at 50F."]);
  });
});

describe("a summary only lands on the chat it was written from", () => {
  test("a chat locked meanwhile keeps no readable summary", async () => {
    const t = setup();
    const threadId = await longChat(t);
    const fetch = stubModel(async () => {
      await lockChat(t, threadId);
      return summaryReply();
    });
    await start(t, threadId);
    await eventually(() => expect(fetch).toHaveBeenCalled());
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    const thread = await threadRow(t, threadId);
    expect(thread?.lock).toBeDefined();
    expect(await summaries(t)).toEqual([]);
    expect(thread?.compactionBoundary).toBeUndefined();
    expect(thread?.compactionStatus).toBeUndefined();
  });

  test("a chat locked and unlocked meanwhile doesn't get the summary from before the lock", async () => {
    const t = setup();
    const threadId = await longChat(t);
    const plain = await messageRows(t, threadId);
    const fetch = stubModel(async () => {
      await lockChat(t, threadId);
      const sealed = await messageRows(t, threadId);
      await t.withIdentity(BOB).mutation(api.lockedThreads.removeLock, {
        threadId,
        title: "Walk-in cooler",
        bodies: sealed.map((row, i) => ({ messageId: row._id, content: plain[i].content, updatedAt: row.updatedAt })),
      });
      return summaryReply();
    });
    await start(t, threadId);
    await eventually(() => expect(fetch).toHaveBeenCalled());
    await eventually(async () => expect((await threadRow(t, threadId))?.compactionCost).toBeGreaterThan(0));
    expect((await threadRow(t, threadId))?.lock).toBeUndefined();
    expect(await summaries(t)).toEqual([]);
  });

  test("a chat rolled back meanwhile doesn't get a summary of the removed messages", async () => {
    const t = setup();
    const threadId = await longChat(t);
    const fetch = stubModel(async () => {
      const [first] = await messageRows(t, threadId);
      await t.withIdentity(BOB).mutation(api.threads.rollbackToMessage, { threadId, messageId: first._id });
      return summaryReply();
    });
    await start(t, threadId);
    await eventually(() => expect(fetch).toHaveBeenCalled());
    // Given back as soon as the summary is refused, not at the 5 minute check.
    await eventually(async () => expect((await threadRow(t, threadId))?.compactionCost).toBeGreaterThan(0));

    expect(await summaries(t)).toEqual([]);
    const thread = await threadRow(t, threadId);
    expect(thread?.compactionBoundary).toBeUndefined();
    expect(thread?.compactionStatus).toBe("idle");
  });
});
