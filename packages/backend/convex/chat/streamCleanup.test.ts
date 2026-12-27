/// <reference types="vite/client" />
import { PersistentTextStreaming, type StreamId } from "@convex-dev/persistent-text-streaming";
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { components, internal } from "../_generated/api";
import schema from "../schema";

const modules = import.meta.glob("/convex/**/*.ts");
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

const stream = (t: T, { final = true } = {}) =>
  t.run(async (ctx) => {
    const streamId = await streams.createStream(ctx);
    await ctx.runMutation(components.persistentTextStreaming.lib.addChunk, { streamId, text: REPLY, final });
    return streamId;
  });

const reply = (t: T, streamId: StreamId, { locked = false } = {}) =>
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
      content: locked ? SEALED : REPLY,
      ...(locked ? { sealed: true } : {}),
      status: "complete",
      streamId,
      createdAt: 2,
      updatedAt: 2,
    });
  });

async function clear(t: T, streamIds: StreamId[]) {
  const result = await t.mutation(internal.streamCleanup.clear, { streamIds });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  return result;
}
const read = (t: T, streamId: StreamId) => t.run((ctx) => streams.getStreamBody(ctx, streamId));

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("clearing old reply streams", () => {
  test("a locked chat's stream goes, and its reply stays as it was", async () => {
    const t = setup();
    const streamId = await stream(t);
    const messageId = await reply(t, streamId, { locked: true });
    const before = await t.run((ctx) => ctx.db.get(messageId));

    expect(await clear(t, [streamId])).toEqual({ deleted: 1, kept: 0 });

    await expect(read(t, streamId)).rejects.toThrow("Stream not found");
    const { streamId: _, ...rest } = before!;
    expect(await t.run((ctx) => ctx.db.get(messageId))).toEqual(rest);
  });

  test("a stream no reply names goes", async () => {
    const t = setup();
    const streamId = await stream(t);

    expect(await clear(t, [streamId])).toEqual({ deleted: 1, kept: 0 });

    await expect(read(t, streamId)).rejects.toThrow("Stream not found");
  });

  test("an open chat's stream stays, even when it is asked for", async () => {
    const t = setup();
    const [open, old] = [await stream(t), await stream(t)];
    const messageId = await reply(t, open);

    expect(await clear(t, [open, old])).toEqual({ deleted: 1, kept: 1 });

    expect(await read(t, open)).toEqual({ text: REPLY, status: "done" });
    expect((await t.run((ctx) => ctx.db.get(messageId)))?.streamId).toBe(open);
  });

  test("a stream still being written stays", async () => {
    const t = setup();
    const streamId = await stream(t, { final: false });

    expect(await clear(t, [streamId])).toEqual({ deleted: 0, kept: 1 });

    expect(await read(t, streamId)).toEqual({ text: REPLY, status: "streaming" });
  });

  test("a second run changes nothing", async () => {
    const t = setup();
    const streamId = await stream(t);
    await reply(t, streamId, { locked: true });
    await clear(t, [streamId]);

    expect(await clear(t, [streamId])).toEqual({ deleted: 0, kept: 0 });
  });
});
