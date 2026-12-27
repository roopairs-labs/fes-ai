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

describe("a summary covers only the turns it was written from", () => {
  type Turn = { prompt: Id<"messages">; reply: Id<"messages"> };

  /** A chat of short turns. The summary covers the first `covered` of them. */
  async function summarizedChat(t: T, { turns, covered }: { turns: number; covered: number }) {
    return await t.run(async (ctx) => {
      const base = Date.now() - 60_000;
      const threadId = await ctx.db.insert("threads", {
        userId: "bob",
        title: "Walk-in cooler",
        titleStatus: "ready",
        createdAt: base,
        updatedAt: base,
      });
      const chat: Turn[] = [];
      for (let turn = 1; turn <= turns; turn += 1) {
        const at = base + turn * 1_000;
        const row = { threadId, userId: "bob", createdAt: at, updatedAt: at };
        chat.push({
          prompt: await ctx.db.insert("messages", { ...row, role: "user", content: `prompt ${turn}` }),
          reply: await ctx.db.insert("messages", {
            ...row,
            role: "assistant",
            content: `reply ${turn}`,
            status: "complete",
            createdAt: at + 1,
          }),
        });
      }
      if (covered > 0) {
        await ctx.db.insert("threadCompaction", { threadId, summary: `turns 1 to ${covered}` });
        await ctx.db.patch(threadId, {
          compactionBoundary: chat[covered - 1].reply,
          compactionMarkers: [{ messageId: chat[covered - 1].reply, createdAt: base + 50_000 }],
          compactionStatus: "ready",
          compactionUpdatedAt: base + 50_000,
        });
      }
      return { threadId, turns: chat };
    });
  }

  /** What the model is sent for a turn. */
  async function sentFor(t: T, streamId: string) {
    const request = await t.query(internal.inference.getRequestForStream, { streamId, userId: "bob" });
    return {
      summary: request.compactionSummary,
      messages: request.messages.map(({ role, content }) => `${role}: ${JSON.stringify(content)}`),
    };
  }

  const retry = async (t: T, threadId: Id<"threads">, messageId: Id<"messages">) =>
    (await t.withIdentity(BOB).mutation(api.messages.resetAssistantMessage, { threadId, messageId })).streamId!;

  async function edit(t: T, threadId: Id<"threads">, messageId: Id<"messages">, content: string) {
    const bob = t.withIdentity(BOB);
    await bob.mutation(api.messages.updateUserMessage, { threadId, messageId, content });
    return (await bob.mutation(api.messages.prepareAssistantRetryFromUser, { threadId, userMessageId: messageId })).streamId;
  }

  const finishReply = (t: T, reply: Id<"messages">, content: string) =>
    t.run((ctx) => ctx.db.patch(reply, { content, status: "complete" }));

  /** What the model is sent for a new message. */
  async function sentNext(t: T, threadId: Id<"threads">) {
    const { streamId } = await t.withIdentity(BOB).mutation(api.messages.sendUserMessage, { threadId, content: "and now?" });
    return await sentFor(t, streamId);
  }

  test("a retried reply gets its question, and later turns get the new reply", async () => {
    const t = setup();
    const { threadId, turns } = await summarizedChat(t, { turns: 3, covered: 3 });
    const streamId = await retry(t, threadId, turns[2].reply);
    expect(await sentFor(t, streamId)).toEqual({ summary: "turns 1 to 3", messages: ['user: "prompt 3"'] });

    await finishReply(t, turns[2].reply, "better reply 3");
    expect((await sentNext(t, threadId)).messages).toEqual([
      'user: "prompt 3"',
      'assistant: "better reply 3"',
      'user: "and now?"',
    ]);
  });

  test("an edited prompt reaches the model, now and in later turns", async () => {
    const t = setup();
    const { threadId, turns } = await summarizedChat(t, { turns: 3, covered: 3 });
    const streamId = await edit(t, threadId, turns[2].prompt, "edited prompt 3");
    expect((await sentFor(t, streamId)).messages).toEqual(['user: "edited prompt 3"']);

    await finishReply(t, turns[2].reply, "reply to the edit");
    expect((await sentNext(t, threadId)).messages).toEqual([
      'user: "edited prompt 3"',
      'assistant: "reply to the edit"',
      'user: "and now?"',
    ]);
  });

  test("editing the first prompt leaves nothing of the summary", async () => {
    const t = setup();
    const { threadId, turns } = await summarizedChat(t, { turns: 2, covered: 2 });
    const streamId = await edit(t, threadId, turns[0].prompt, "edited prompt 1");
    expect(await sentFor(t, streamId)).toEqual({ summary: undefined, messages: ['user: "edited prompt 1"'] });
    expect(await summaries(t)).toEqual([]);
    expect(await shownStatus(t, threadId)).toBe("idle");
  });

  test('the "Earlier context compacted" line stays right below what the summary covers', async () => {
    const t = setup();
    const lines = async (threadId: Id<"threads">) =>
      (await threadRow(t, threadId))?.compactionMarkers?.map((marker) => marker.messageId);
    const long = await summarizedChat(t, { turns: 3, covered: 3 });
    await retry(t, long.threadId, long.turns[2].reply);
    expect(await lines(long.threadId)).toEqual([long.turns[1].reply]);

    const short = await summarizedChat(t, { turns: 1, covered: 1 });
    await retry(t, short.threadId, short.turns[0].reply);
    expect(await lines(short.threadId)).toEqual([]);
  });

  test("a retry after the summarized part keeps the summary as it is", async () => {
    const t = setup();
    const { threadId, turns } = await summarizedChat(t, { turns: 3, covered: 2 });
    const streamId = await retry(t, threadId, turns[2].reply);
    expect(await sentFor(t, streamId)).toEqual({ summary: "turns 1 to 2", messages: ['user: "prompt 3"'] });
    expect((await threadRow(t, threadId))?.compactionBoundary).toBe(turns[1].reply);
  });

  test("a retry while the summary is written keeps the old reply out", async () => {
    const t = setup();
    const threadId = await longChat(t);
    const [, reply] = await messageRows(t, threadId);
    const old = heldSummary();
    const fetch = stubModel(old.answer);
    await start(t, threadId);
    await eventually(() => expect(fetch).toHaveBeenCalled());

    await retry(t, threadId, reply._id);
    old.release();
    await eventually(async () => expect((await threadRow(t, threadId))?.compactionCost).toBeGreaterThan(0));
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await summaries(t)).toEqual([]);

    await finishReply(t, reply._id, "The cooler is at 35F.");
    expect((await sentNext(t, threadId)).messages).toContain('assistant: "The cooler is at 35F."');
  });

  test("a reply still being written stays out of the summary and reaches later turns", async () => {
    const t = setup();
    const threadId = await longChat(t);
    const [, firstReply] = await messageRows(t, threadId);
    const live = await t.run(async (ctx) => {
      const now = Date.now();
      const row = { threadId, userId: "bob", createdAt: now, updatedAt: now };
      await ctx.db.insert("messages", { ...row, role: "user", content: "And the freezer?" });
      return await ctx.db.insert("messages", {
        ...row,
        role: "assistant",
        content: "",
        status: "streaming",
        createdAt: now + 1,
      });
    });
    let request = "";
    stubModel(async (init) => {
      request ||= String(init?.body);
      return summaryReply();
    });
    await start(t, threadId);
    await eventually(async () => expect((await threadRow(t, threadId))?.compactionStatus).toBe("ready"));
    expect(request).not.toContain("And the freezer?");
    expect((await threadRow(t, threadId))?.compactionBoundary).toBe(firstReply._id);

    await finishReply(t, live, "The freezer is at 0F.");
    await vi.advanceTimersByTimeAsync(1_000);
    expect((await sentNext(t, threadId)).messages).toEqual([
      'user: "And the freezer?"',
      'assistant: "The freezer is at 0F."',
      'user: "and now?"',
    ]);
  });

  test("what a failed reply says went wrong stays out of the summary", async () => {
    const t = setup();
    const threadId = await longChat(t);
    const [, reply] = await messageRows(t, threadId);
    await t.run((ctx) => ctx.db.patch(reply._id, { content: "The provider is overloaded.", status: "error" }));
    let request = "";
    stubModel(async (init) => {
      request ||= String(init?.body);
      return summaryReply();
    });
    await start(t, threadId);
    await eventually(async () => expect((await threadRow(t, threadId))?.compactionStatus).toBe("ready"));
    expect(request).toContain("walk-in cooler readings");
    expect(request).not.toContain("The provider is overloaded.");
  });

  test("a chat whose only reply is still being written isn't summarized", async () => {
    const t = setup();
    const threadId = await longChat(t);
    const [, reply] = await messageRows(t, threadId);
    await t.run((ctx) => ctx.db.patch(reply._id, { content: "", status: "streaming" }));
    const fetch = stubModel(async () => summaryReply());
    await start(t, threadId);
    await eventually(async () => expect((await threadRow(t, threadId))?.compactionStatus).toBe("idle"));
    expect(fetch).not.toHaveBeenCalled();
  });
});
