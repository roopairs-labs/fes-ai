/// <reference types="vite/client" />
import { PersistentTextStreaming, type StreamId } from "@convex-dev/persistent-text-streaming";
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, components, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import schema from "../schema";

/* A retry, or an edit of the message before it, starts a reply over on a new
   stream. The app can't open the old one after that. It goes once the new reply
   is saved, and not before. */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const ANN = { subject: "ann", issuer: ISSUER, tokenIdentifier: `${ISSUER}|ann` };
const streams = new PersistentTextStreaming(components.persistentTextStreaming);
const MINUTE = 60 * 1000;
const FIRST_LOOK = 16 * MINUTE;
const SECOND_LOOK = 25 * 60 * MINUTE;
const SEALED = "wlk1.aXY.c2VhbGVk";
const LOCK = { version: 1, salt: "c2FsdA", iterations: 1, passwordWrapped: "aXY.d3JhcA", recoveryWrapped: "aXY.d3JhcA" };

function setup() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  return t;
}
type T = ReturnType<typeof setup>;

/** A question and its finished, streamed reply. */
async function chat(t: T, { locked = false } = {}) {
  return await t.run(async (ctx) => {
    const threadId = await ctx.db.insert("threads", {
      userId: "ann",
      title: "Walk-in cooler",
      titleStatus: "ready",
      createdAt: 1,
      updatedAt: 1,
      ...(locked ? { lock: LOCK, lockedTitle: SEALED } : {}),
    });
    const row = { threadId, userId: "ann", ...(locked ? { sealed: true } : {}) };
    const question = await ctx.db.insert("messages", {
      ...row,
      role: "user",
      content: locked ? SEALED : "Why is it warm?",
      createdAt: 1,
      updatedAt: 1,
    });
    const first = await streams.createStream(ctx);
    await ctx.runMutation(components.persistentTextStreaming.lib.addChunk, { streamId: first, text: "The fan.", final: true });
    const reply = await ctx.db.insert("messages", {
      ...row,
      role: "assistant",
      content: locked ? SEALED : "The fan.",
      status: "complete",
      phases: [],
      streamId: first,
      createdAt: 2,
      updatedAt: 2,
    });
    return { threadId, question, reply, first };
  });
}
type Chat = Awaited<ReturnType<typeof chat>>;

/** The test plays the part of the turn, so the real one is called off. */
async function callOffTurn(t: T) {
  await t.run(async (ctx) => {
    for (const job of await ctx.db.system.query("_scheduled_functions").collect()) {
      if (job.name.includes("runAssistantTurn") && job.state.kind === "pending") await ctx.scheduler.cancel(job._id);
    }
  });
}

async function retry(t: T, { threadId, reply }: Chat) {
  const { streamId } = await t.withIdentity(ANN).mutation(api.messages.resetAssistantMessage, { threadId, messageId: reply });
  await callOffTurn(t);
  return streamId as StreamId;
}

async function edit(t: T, { threadId, question }: Chat) {
  const ann = t.withIdentity(ANN);
  await ann.mutation(api.messages.updateUserMessage, { threadId, messageId: question, content: "Why is it cold?" });
  const { streamId } = await ann.mutation(api.messages.prepareAssistantRetryFromUser, { threadId, userMessageId: question });
  await callOffTurn(t);
  return streamId as StreamId;
}

const finish = (t: T, { reply }: Chat, streamId: string) =>
  t.mutation(internal.inference.setAssistantStatus, { assistantId: reply, streamId, status: "complete", content: "The door seal." });
const fail = (t: T, streamId: string) =>
  t.mutation(internal.streamWatchdog.failTurnForStream, { streamId, content: "The model didn't answer." });
const stop = (t: T, { threadId, reply }: Chat, streamId: string, content: string) =>
  t.withIdentity(ANN).mutation(api.messages.updateAssistantMessage, {
    threadId,
    messageId: reply,
    streamId,
    content,
    status: "stopped",
  });

/** Lets time pass, and runs what comes due. */
async function pass(t: T, ms: number) {
  vi.advanceTimersByTime(ms);
  await t.finishInProgressScheduledFunctions();
}

/** Whether another look at a new reply is still to come. */
const looksAgain = (t: T) =>
  t.run(async (ctx) =>
    (await ctx.db.system.query("_scheduled_functions").collect()).some(
      (job) => job.name === "replacedStreams:look" && job.state.kind === "pending",
    ),
  );

const isStored = (t: T, streamId: StreamId) =>
  t.run((ctx) =>
    streams.getStreamBody(ctx, streamId).then(
      () => true,
      () => false,
    ),
  );

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe.each([
  { how: "a retry", startOver: retry },
  { how: "an edit", startOver: edit },
])("the old stream after $how", ({ startOver }) => {
  test("goes once the new reply is saved, and the new one stays", async () => {
    const t = setup();
    const one = await chat(t);
    const second = await startOver(t, one);
    await finish(t, one, second);
    expect(await isStored(t, one.first)).toBe(true);

    await pass(t, FIRST_LOOK);

    expect(await isStored(t, one.first)).toBe(false);
    expect(await isStored(t, second)).toBe(true);
    expect(await t.run((ctx) => ctx.db.get(one.reply))).toMatchObject({ content: "The door seal.", streamId: second });
  });

  test("stays while the new reply is being written", async () => {
    const t = setup();
    const one = await chat(t);
    const second = await startOver(t, one);

    await pass(t, FIRST_LOOK);
    expect(await isStored(t, one.first)).toBe(true);

    await finish(t, one, second);
    await pass(t, SECOND_LOOK);
    expect(await isStored(t, one.first)).toBe(false);
  });

  test("stays when the new reply fails", async () => {
    const t = setup();
    const one = await chat(t);
    await fail(t, await startOver(t, one));

    await pass(t, FIRST_LOOK);
    expect(await looksAgain(t)).toBe(true);
    await pass(t, SECOND_LOOK);

    expect(await isStored(t, one.first)).toBe(true);
    expect(await looksAgain(t)).toBe(false);
  });

  test("goes when a failed reply is tried again and saved", async () => {
    const t = setup();
    const one = await chat(t);
    const second = await startOver(t, one);
    await fail(t, second);
    await pass(t, FIRST_LOOK);

    const third = await startOver(t, one);
    await finish(t, one, third);
    await pass(t, SECOND_LOOK);

    expect(await isStored(t, one.first)).toBe(false);
    expect(await isStored(t, second)).toBe(false);
    expect(await isStored(t, third)).toBe(true);
  });

  test("goes when the new reply is stopped part way", async () => {
    const t = setup();
    const one = await chat(t);
    await stop(t, one, await startOver(t, one), "The door");

    await pass(t, FIRST_LOOK);

    expect(await isStored(t, one.first)).toBe(false);
  });

  test("stays when the new reply is stopped before it says anything", async () => {
    const t = setup();
    const one = await chat(t);
    await stop(t, one, await startOver(t, one), "");

    await pass(t, FIRST_LOOK);
    await pass(t, SECOND_LOOK);

    expect(await isStored(t, one.first)).toBe(true);
  });

  test("goes when the reply is deleted meanwhile", async () => {
    const t = setup();
    const one = await chat(t);
    await startOver(t, one);
    await t.withIdentity(ANN).mutation(api.threads.deleteThread, { threadId: one.threadId });

    await pass(t, FIRST_LOOK);

    expect(await isStored(t, one.first)).toBe(false);
  });
});

describe("the old stream after a retry in a locked chat", () => {
  const retryLocked = (t: T, { threadId, reply }: Chat) =>
    t.withIdentity(ANN).mutation(api.lockedThreads.resetLockedTurn, {
      threadId,
      assistantId: reply,
      attempts: true,
      transcriptRevision: 0,
    });
  const settle = (t: T, { threadId, reply }: Chat, attemptId: string | undefined, status: "complete" | "error") =>
    t.withIdentity(ANN).mutation(api.lockedThreads.finishLockedTurn, {
      threadId,
      assistantId: reply as Id<"messages">,
      content: status === "complete" ? SEALED : "",
      status,
      attemptId,
    });

  test("goes once the new reply is saved", async () => {
    const t = setup();
    const one = await chat(t, { locked: true });
    const { attemptId } = await retryLocked(t, one);
    await settle(t, one, attemptId, "complete");

    await pass(t, FIRST_LOOK);

    expect(await isStored(t, one.first)).toBe(false);
  });

  test("stays when the new reply fails", async () => {
    const t = setup();
    const one = await chat(t, { locked: true });
    const { attemptId } = await retryLocked(t, one);
    await settle(t, one, attemptId, "error");

    await pass(t, FIRST_LOOK);
    await pass(t, SECOND_LOOK);

    expect(await isStored(t, one.first)).toBe(true);
  });
});
