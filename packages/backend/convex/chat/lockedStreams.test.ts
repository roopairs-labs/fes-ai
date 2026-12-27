/// <reference types="vite/client" />
import { PersistentTextStreaming, type StreamId } from "@convex-dev/persistent-text-streaming";
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, components, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import schema from "../schema";
import { INTERRUPTED_TURN_MESSAGE } from "../streamWatchdog";

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const ANN = { subject: "ann", issuer: ISSUER, tokenIdentifier: `${ISSUER}|ann` };
const streams = new PersistentTextStreaming(components.persistentTextStreaming);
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
  const t = convexTest(schema, modules);
  streaming.register(t);
  return t;
}
type T = ReturnType<typeof setup>;

const settle = (t: T) => t.finishAllScheduledFunctions(vi.runAllTimers);
const streamText = (t: T, streamId: StreamId) => t.run((ctx) => streams.getStreamBody(ctx, streamId));

/** A chat with one question and `replies` finished, streamed replies. */
async function chat(t: T, { replies = 1, sealed = false } = {}) {
  return await t.run(async (ctx) => {
    const threadId = await ctx.db.insert("threads", {
      userId: "ann",
      title: "Walk-in cooler",
      createdAt: 1,
      updatedAt: 1,
      ...(sealed ? { lock: LOCK, lockedTitle: SEALED } : {}),
    });
    const row = { threadId, userId: "ann", ...(sealed ? { sealed } : {}) };
    const question = await ctx.db.insert("messages", {
      ...row,
      role: "user",
      content: sealed ? SEALED : "Why is it warm?",
      createdAt: 1,
      updatedAt: 1,
    });
    const rows: { messageId: Id<"messages">; streamId?: StreamId; updatedAt: number }[] = [
      { messageId: question, updatedAt: 1 },
    ];
    for (let at = 2; at < replies + 2; at += 1) {
      const streamId = await streams.createStream(ctx);
      await ctx.runMutation(components.persistentTextStreaming.lib.addChunk, { streamId, text: REPLY, final: true });
      const messageId = await ctx.db.insert("messages", {
        ...row,
        role: "assistant",
        content: sealed ? SEALED : REPLY,
        status: "complete",
        phases: [],
        streamId,
        createdAt: at,
        updatedAt: at,
      });
      rows.push({ messageId, streamId, updatedAt: at });
    }
    return { threadId, rows, streamIds: rows.flatMap((each) => each.streamId ?? []) };
  });
}

const lock = (t: T, threadId: Id<"threads">, rows: { messageId: Id<"messages">; updatedAt: number }[]) =>
  t.withIdentity(ANN).mutation(api.lockedThreads.lockThread, {
    threadId,
    lock: LOCK,
    lockedTitle: SEALED,
    bodies: rows.map(({ messageId, updatedAt }) => ({ messageId, updatedAt, content: SEALED })),
  });

const retry = (t: T, threadId: Id<"threads">, assistantId: Id<"messages">) =>
  t.withIdentity(ANN).mutation(api.lockedThreads.resetLockedTurn, {
    threadId,
    assistantId,
    attempts: true,
    transcriptRevision: 0,
  });

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("reply streams in locked chats", () => {
  test("locking a chat removes its replies' streams", async () => {
    const t = setup();
    const { threadId, rows, streamIds } = await chat(t, { replies: 501 });

    await lock(t, threadId, rows);
    await settle(t);

    const saved = await t.run((ctx) => ctx.db.query("messages").collect());
    expect(saved.every((row) => row.content === SEALED && row.streamId === undefined)).toBe(true);
    for (const streamId of [streamIds[0]!, streamIds.at(-1)!]) {
      await expect(streamText(t, streamId)).rejects.toThrow("Stream not found");
    }
  });

  test("another chat's streams stay", async () => {
    const t = setup();
    const locked = await chat(t);
    const open = await chat(t);

    await lock(t, locked.threadId, locked.rows);
    await settle(t);

    expect(await streamText(t, open.streamIds[0]!)).toEqual({ text: REPLY, status: "done" });
  });

  test("a refused lock keeps every stream and row as it was", async () => {
    const t = setup();
    const { threadId, rows, streamIds } = await chat(t);

    await expect(lock(t, threadId, rows.slice(1))).rejects.toThrow("This chat changed during the lock operation.");
    await settle(t);

    expect(await streamText(t, streamIds[0]!)).toEqual({ text: REPLY, status: "done" });
    const saved = await t.run((ctx) => ctx.db.query("messages").collect());
    expect(saved.map((row) => row.streamId)).toEqual([undefined, streamIds[0]]);
  });

  test("a sealed reply's stream reads as empty", async () => {
    const t = setup();
    const { streamIds } = await chat(t, { sealed: true });

    const body = await t.withIdentity(ANN).query(api.messages.getStreamBody, { streamId: streamIds[0]! });

    expect(body).toEqual({ text: "", status: "done" });
  });

  test("retrying a reply drops its old stream", async () => {
    const t = setup();
    const { threadId, rows, streamIds } = await chat(t, { sealed: true });

    await retry(t, threadId, rows[1]!.messageId);

    const reopened = await t.run((ctx) => ctx.db.get(rows[1]!.messageId));
    expect(reopened).toMatchObject({ status: "streaming", content: "" });
    expect(reopened?.streamId).toBeUndefined();
    await expect(
      t.withIdentity(ANN).query(api.messages.getStreamBody, { streamId: streamIds[0]! }),
    ).rejects.toThrow("Stream not found");
  });

  test("a retry whose tab goes away ends as interrupted", async () => {
    const t = setup();
    const { threadId, rows } = await chat(t, { sealed: true });
    await retry(t, threadId, rows[1]!.messageId);

    vi.setSystemTime(Date.now() + 4 * 60 * 1000);
    await t.mutation(internal.streamWatchdog.sweepStuckAssistantTurns, {});

    const settled = await t.run((ctx) => ctx.db.get(rows[1]!.messageId));
    expect(settled).toMatchObject({ status: "error", content: INTERRUPTED_TURN_MESSAGE });
  });

  test("an ordinary reply's stream still reads", async () => {
    const t = setup();
    const { streamIds } = await chat(t);

    const body = await t.withIdentity(ANN).query(api.messages.getStreamBody, { streamId: streamIds[0]! });

    expect(body).toEqual({ text: REPLY, status: "done" });
  });
});
