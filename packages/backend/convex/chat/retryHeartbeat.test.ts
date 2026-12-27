/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import schema from "../schema";

/* Retry starts the watchdog's clock over. With the heartbeat of the attempt
   before it, the watchdog could take the new attempt for dead before its job
   has written anything, and a reply that has ended stays ended. */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://clerk.test";
const BOB = { subject: "bob", issuer: ISSUER, tokenIdentifier: `${ISSUER}|bob` };
const HOUR = 60 * 60 * 1000;

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

/** A chat whose reply failed an hour ago, with the heartbeat it had then. */
async function failedReply() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  const then = Date.now() - HOUR;
  const ids = await t.run(async (ctx) => {
    const threadId = await ctx.db.insert("threads", {
      userId: "bob",
      title: "Walk-in cooler",
      titleStatus: "ready",
      createdAt: then,
      updatedAt: then,
    });
    const userMessageId = await ctx.db.insert("messages", {
      threadId,
      userId: "bob",
      role: "user",
      content: "why is the cooler warm",
      createdAt: then,
      updatedAt: then,
    });
    const assistantId = await ctx.db.insert("messages", {
      threadId,
      userId: "bob",
      role: "assistant",
      content: "boom",
      createdAt: then + 1,
      updatedAt: then + 1,
      status: "error",
      phases: [],
      model: "Fast",
      thinking: false,
      search: false,
      heartbeatAt: then + 1,
    });
    return { threadId, userMessageId, assistantId };
  });
  return { t, ...ids };
}

describe("the watchdog runs right after a retry", () => {
  test("Retry on the reply: the new attempt is left alone", async () => {
    const { t, threadId, assistantId } = await failedReply();
    await t.withIdentity(BOB).mutation(api.messages.resetAssistantMessage, {
      threadId,
      messageId: assistantId,
    });
    expect(await t.mutation(internal.streamWatchdog.sweepStuckAssistantTurns, {})).toBe(0);
    expect((await t.run((ctx) => ctx.db.get(assistantId)))?.status).toBe("streaming");
  });

  test("Retry on the prompt: the new attempt is left alone", async () => {
    const { t, threadId, userMessageId, assistantId } = await failedReply();
    await t.withIdentity(BOB).mutation(api.messages.prepareAssistantRetryFromUser, {
      threadId,
      userMessageId,
    });
    expect(await t.mutation(internal.streamWatchdog.sweepStuckAssistantTurns, {})).toBe(0);
    expect((await t.run((ctx) => ctx.db.get(assistantId)))?.status).toBe("streaming");
  });

  test("a message queued behind the retry keeps waiting", async () => {
    const { t, threadId, assistantId } = await failedReply();
    const asBob = t.withIdentity(BOB);
    await asBob.mutation(api.messages.resetAssistantMessage, { threadId, messageId: assistantId });
    const queued = await asBob.mutation(api.messageQueue.enqueue, {
      threadId,
      content: "and the freezer?",
    });
    expect(queued.sentNow).toBe(false);
    await t.mutation(internal.streamWatchdog.sweepStuckAssistantTurns, {});
    expect(await t.run((ctx) => ctx.db.query("queuedMessages").collect())).toHaveLength(1);
  });
});
