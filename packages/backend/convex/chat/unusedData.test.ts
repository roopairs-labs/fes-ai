/// <reference types="vite/client" />
import { PersistentTextStreaming, type StreamId } from "@convex-dev/persistent-text-streaming";
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, components, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { LOCKED_REPLY_FAILED, LOCKED_THREAD_TITLE } from "../lockedThreads";
import schema from "../schema";
import { writeCompactionSummary } from "../threadCompaction";

const modules = import.meta.glob("/convex/**/*.ts");
const streams = new PersistentTextStreaming(components.persistentTextStreaming);
const ISSUER = "https://test.fes.ai";
const ANN = { subject: "ann", issuer: ISSUER, tokenIdentifier: `${ISSUER}|ann` };
const REPLY = "Check the condenser fan.";
const SEALED = "wlk1.aXY.c2VhbGVk";
const LOCK = {
  version: 1,
  salt: "c2FsdA",
  iterations: 1,
  passwordWrapped: "aXY.d3JhcA",
  recoveryWrapped: "aXY.d3JhcA",
};

function setup() {
  const t = convexTest({ schema, modules, transactionLimits: true });
  streaming.register(t);
  return t;
}
type T = ReturnType<typeof setup>;

const stream = (t: T, { final = true } = {}) =>
  t.run(async (ctx) => {
    const streamId = await streams.createStream(ctx);
    await ctx.runMutation(components.persistentTextStreaming.lib.addChunk, { streamId, text: REPLY, final });
    return streamId;
  });

const reply = (t: T, streamId: StreamId, { locked = false, content = "" } = {}) =>
  t.run(async (ctx) => {
    const threadId = await ctx.db.insert("threads", {
      userId: "ann",
      title: "Walk-in cooler",
      createdAt: 1,
      updatedAt: 1,
      ...(locked ? { lock: LOCK, lockedTitle: SEALED } : {}),
    });
    return await ctx.db.insert("messages", {
      threadId,
      userId: "ann",
      role: "assistant",
      content: content || (locked ? SEALED : REPLY),
      ...(locked ? { sealed: true } : {}),
      status: "complete",
      streamId,
      createdAt: 2,
      updatedAt: 2,
    });
  });

async function clear(t: T, streamIds: StreamId[]) {
  const result = await t.mutation(internal.unusedData.clearStreams, { streamIds });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  return result;
}
const read = (t: T, streamId: StreamId) => t.run((ctx) => streams.getStreamBody(ctx, streamId));

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("FES_ACCESS_MODE", "public");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("clearing old reply streams", () => {
  test("a locked chat's stream goes, and its reply stays as it was", async () => {
    const t = setup();
    const streamId = await stream(t);
    const messageId = await reply(t, streamId, { locked: true });
    const before = await t.run((ctx) => ctx.db.get(messageId));

    expect(await clear(t, [streamId])).toEqual({ done: 1, deleted: 1, kept: 0 });

    await expect(read(t, streamId)).rejects.toThrow("Stream not found");
    const { streamId: _, ...rest } = before!;
    expect(await t.run((ctx) => ctx.db.get(messageId))).toEqual(rest);
  });

  test("a stream no reply names goes", async () => {
    const t = setup();
    const streamId = await stream(t);

    expect(await clear(t, [streamId])).toEqual({ done: 1, deleted: 1, kept: 0 });

    await expect(read(t, streamId)).rejects.toThrow("Stream not found");
  });

  test("an open chat's stream stays, even when it is asked for", async () => {
    const t = setup();
    const [open, old] = [await stream(t), await stream(t)];
    const messageId = await reply(t, open);

    expect(await clear(t, [open, old])).toEqual({ done: 2, deleted: 1, kept: 1 });

    expect(await read(t, open)).toEqual({ text: REPLY, status: "done" });
    expect((await t.run((ctx) => ctx.db.get(messageId)))?.streamId).toBe(open);
  });

  test("a stream still being written, or not started yet, stays", async () => {
    const t = setup();
    const writing = await stream(t, { final: false });
    const waiting = await t.run((ctx) => streams.createStream(ctx));

    expect(await clear(t, [writing, waiting])).toEqual({ done: 2, deleted: 0, kept: 2 });

    expect(await read(t, writing)).toEqual({ text: REPLY, status: "streaming" });
    expect(await read(t, waiting)).toEqual({ text: "", status: "pending" });
  });

  test("a second run changes nothing", async () => {
    const t = setup();
    const streamId = await stream(t);
    await reply(t, streamId, { locked: true });
    await clear(t, [streamId]);

    expect(await clear(t, [streamId])).toEqual({ done: 1, deleted: 0, kept: 0 });
  });

  test("long replies take more than one call, and none is left", async () => {
    const t = setup();
    const streamIds: StreamId[] = [];
    for (let i = 0; i < 20; i += 1) {
      const streamId = await stream(t);
      await reply(t, streamId, { locked: true, content: "c".repeat(900_000) });
      streamIds.push(streamId);
    }

    let deleted = 0;
    let calls = 0;
    for (let left = streamIds; left.length > 0; calls += 1) {
      const result = await clear(t, left);
      left = left.slice(result.done);
      deleted += result.deleted;
    }

    expect(deleted).toBe(20);
    expect(calls).toBeGreaterThan(1);
  });

  test("one call saves little enough to leave room for everyone else", async () => {
    const t = setup();
    const streamIds: StreamId[] = [];
    for (let i = 0; i < 40; i += 1) {
      const streamId = await stream(t);
      await reply(t, streamId, { locked: true, content: "c".repeat(100_000) });
      streamIds.push(streamId);
    }

    const { done } = await clear(t, streamIds);

    expect(done * 100_000).toBeLessThan(2 * 1024 * 1024);
  });
});

describe("resetting locked chats", () => {
  const NAME = "Walk-in cooler";
  type Chat = { threadId: Id<"threads">; messageId: Id<"messages"> };

  const chat = (t: T): Promise<Chat> =>
    t.run(async (ctx) => {
      const times = { createdAt: 1, updatedAt: 1 };
      const threadId = await ctx.db.insert("threads", { userId: "ann", title: NAME, titleStatus: "ready", ...times });
      const messageId = await ctx.db.insert("messages", { threadId, userId: "ann", role: "user", content: "Why?", ...times });
      return { threadId, messageId };
    });

  /** Locks the chat the way its owner's tab does. */
  const lock = (t: T, { threadId, messageId }: Chat) =>
    t.withIdentity(ANN).mutation(api.lockedThreads.lockThread, {
      threadId,
      lock: LOCK,
      lockedTitle: SEALED,
      bodies: [{ messageId, content: SEALED, updatedAt: 1 }],
    });

  /** A name and a summary, saved the way older code saved them. */
  const save = (t: T, { threadId, messageId }: Chat, { onChatRow = false } = {}) =>
    t.run(async (ctx) => {
      const thread = (await ctx.db.get(threadId))!;
      if (!onChatRow) await writeCompactionSummary(ctx, thread, "They checked the fan.");
      await ctx.db.patch(threadId, {
        title: NAME,
        ...(onChatRow ? { compactionSummary: "They checked the fan." } : {}),
        compactionBoundary: messageId,
        compactionMarkers: [{ messageId, createdAt: 3 }],
        compactionStatus: "ready",
        compactionUpdatedAt: 3,
      });
    });

  const stored = (t: T, { threadId }: Chat) =>
    t.run(async (ctx) => ({
      row: await ctx.db.get(threadId),
      summaries: await ctx.db.query("threadCompaction").collect(),
    }));

  const reset = (t: T, { threadId }: Chat) =>
    t.mutation(internal.unusedData.resetLockedChats, { threadIds: [threadId] });

  test.each([
    ["a summary of its own", false],
    ["a summary on the chat's row", true],
  ])("a locked chat with %s goes back to what locking left", async (_name, onChatRow) => {
    const t = setup();
    const target = await chat(t);
    await lock(t, target);
    const locked = await stored(t, target);
    expect(locked).toMatchObject({ row: { title: LOCKED_THREAD_TITLE, lockedTitle: SEALED }, summaries: [] });
    await save(t, target, { onChatRow });

    expect(await reset(t, target)).toEqual({ done: 1, reset: 1 });

    expect(await stored(t, target)).toEqual(locked);
  });

  test("long summaries take more than one call, and none is left", async () => {
    const t = setup();
    const threadIds: Id<"threads">[] = [];
    for (let i = 0; i < 20; i += 1) {
      const target = await chat(t);
      await lock(t, target);
      await t.run((ctx) =>
        ctx.db.insert("threadCompaction", { threadId: target.threadId, summary: "s".repeat(900_000) }),
      );
      threadIds.push(target.threadId);
    }

    let calls = 0;
    for (let left = threadIds; left.length > 0; calls += 1) {
      const { done } = await t.mutation(internal.unusedData.resetLockedChats, { threadIds: left });
      left = left.slice(done);
    }

    expect(calls).toBeGreaterThan(1);
    expect(await t.run((ctx) => ctx.db.query("threadCompaction").first())).toBeNull();
  });

  test("a chat that isn't locked stays as it is, even when it is asked for", async () => {
    const t = setup();
    const target = await chat(t);
    await save(t, target);
    const before = await stored(t, target);

    expect(await reset(t, target)).toEqual({ done: 1, reset: 0 });

    expect(await stored(t, target)).toEqual(before);
  });

  test("a second run changes nothing", async () => {
    const t = setup();
    const target = await chat(t);
    await lock(t, target);
    await save(t, target);
    await reset(t, target);
    const once = await stored(t, target);

    await reset(t, target);

    expect(await stored(t, target)).toEqual(once);
  });
});

describe("resetting failed replies in locked chats", () => {
  const REASON = "The model could not read the message.";
  type Reply = { locked?: boolean; status?: "error" | "complete"; content?: string; sealed?: true };

  const failed = (t: T, { locked = true, status = "error", content = REASON, sealed }: Reply = {}) =>
    t.run(async (ctx) => {
      const threadId = await ctx.db.insert("threads", {
        userId: "ann",
        title: LOCKED_THREAD_TITLE,
        createdAt: 1,
        updatedAt: 1,
        ...(locked ? { lock: LOCK, lockedTitle: SEALED, transcriptRevision: 4 } : {}),
      });
      return await ctx.db.insert("messages", {
        threadId,
        userId: "ann",
        role: "assistant",
        content,
        sealed,
        status,
        durationMs: 900,
        createdAt: 2,
        updatedAt: 2,
      });
    });

  const stored = (t: T, messageId: Id<"messages">) =>
    t.run(async (ctx) => {
      const row = (await ctx.db.get(messageId))!;
      return { row, chat: await ctx.db.get(row.threadId) };
    });

  const reset = (t: T, messageIds: Id<"messages">[]) =>
    t.mutation(internal.unusedData.resetFailedReplies, { messageIds });

  test("it says what a failed reply says today, and the rest stays as it was", async () => {
    const t = setup();
    const messageId = await failed(t);
    const before = await stored(t, messageId);

    expect(await reset(t, [messageId])).toEqual({ done: 1, reset: 1 });

    const after = await stored(t, messageId);
    expect(after.row).toEqual({ ...before.row, content: LOCKED_REPLY_FAILED, updatedAt: expect.any(Number) });
    // How an open tab sees that its copy is old. The chat keeps its place in the list.
    expect(after.row.updatedAt).not.toBe(2);
    expect(after.chat).toEqual({ ...before.chat, transcriptRevision: 5 });
  });

  test.each<[string, Reply]>([
    ["a sealed one", { content: SEALED, sealed: true }],
    ["one in a chat that isn't locked", { locked: false }],
    ["a finished reply", { status: "complete", content: REPLY }],
    ["one with no text", { content: "" }],
    ["one that says it already", { content: LOCKED_REPLY_FAILED }],
  ])("%s stays as it is, even when it is asked for", async (_name, reply) => {
    const t = setup();
    const messageId = await failed(t, reply);
    const before = await stored(t, messageId);

    expect(await reset(t, [messageId])).toEqual({ done: 1, reset: 0 });

    expect(await stored(t, messageId)).toEqual(before);
  });

  test("long ones take more than one call, and none is left", async () => {
    const t = setup();
    const messageIds: Id<"messages">[] = [];
    for (let i = 0; i < 20; i += 1) messageIds.push(await failed(t, { content: "e".repeat(900_000) }));

    let calls = 0;
    for (let left = messageIds; left.length > 0; calls += 1) {
      const { done } = await reset(t, left);
      left = left.slice(done);
    }

    expect(calls).toBeGreaterThan(1);
    const texts = await t.run(async (ctx) => (await ctx.db.query("messages").collect()).map((row) => row.content));
    expect(new Set(texts)).toEqual(new Set([LOCKED_REPLY_FAILED]));
  });
});
