/// <reference types="vite/client" />
import { PersistentTextStreaming } from "@convex-dev/persistent-text-streaming";
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, components, internal } from "../_generated/api";
import schema from "../schema";

/* Memory keeps a reply the way its chat shows it. The job that saves it starts
   once the reply has ended and is handed everything the model wrote. By then
   the reply may have been stopped, asked for again, removed or locked. */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const BOB = { subject: "bob", issuer: ISSUER, tokenIdentifier: `${ISSUER}|bob` };
const streams = new PersistentTextStreaming(components.persistentTextStreaming);
const MEMORY_SETTINGS = "https://api.supermemory.ai/v3/settings";
const MEMORY_DOCUMENTS = "https://api.supermemory.ai/v3/documents";

const QUESTION = "Why is the walk-in warm?";
const WRITTEN = "The door seal is torn. Replace it, then check the evaporator fan.";
const ON_SCREEN = "The door seal is torn.";
const SECOND_ANSWER = "The evaporator is iced over.";

const SEALED = "wlk1.aXY.c2VhbGVk";
const LOCK = {
  version: 1,
  salt: "c2FsdA",
  iterations: 1,
  passwordWrapped: "aXY.d3JhcA",
  recoveryWrapped: "aXY.d3JhcA",
};

// A busy CI machine can take seconds to load the backend.
vi.setConfig({ testTimeout: 30_000 });

function setup() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  return t;
}
type T = ReturnType<typeof setup>;

const asBob = (t: T) => t.withIdentity(BOB);

/** A question whose reply is being written. `run` names the turn writing it. */
async function seedChat(t: T) {
  return await t.run(async (ctx) => {
    const at = Date.now();
    const row = { userId: "bob", createdAt: at, updatedAt: at };
    const threadId = await ctx.db.insert("threads", { ...row, title: "Walk-in cooler" });
    const questionId = await ctx.db.insert("messages", { ...row, threadId, role: "user", content: QUESTION });
    const run: string = await streams.createStream(ctx);
    const replyId = await ctx.db.insert("messages", {
      ...row,
      createdAt: at + 1,
      threadId,
      role: "assistant",
      content: "",
      status: "streaming",
      phases: [],
      streamId: run,
    });
    return { threadId, questionId, replyId, run };
  });
}
type Chat = Awaited<ReturnType<typeof seedChat>>;
type Change = (t: T, chat: Chat) => Promise<unknown>;

const finish = (t: T, { replyId, run }: Chat, content = WRITTEN) =>
  t.mutation(internal.inference.setAssistantStatus, {
    assistantId: replyId,
    streamId: run,
    status: "complete",
    content,
  });

const stop: Change = (t, { threadId, replyId, run }) =>
  asBob(t).mutation(api.messages.updateAssistantMessage, {
    threadId,
    messageId: replyId,
    streamId: run,
    status: "stopped",
    content: ON_SCREEN,
  });

/** Asks for the reply again. Returns the run that writes it from here on. */
async function tryAgain(t: T, { threadId, replyId }: Chat): Promise<string> {
  const { streamId } = await asBob(t).mutation(api.messages.resetAssistantMessage, { threadId, messageId: replyId });
  return streamId;
}

/** The chat's messages as its owner's tab sends them back, with new text. */
async function bodies(t: T, { threadId }: Chat, content: string) {
  const rows = await t.run((ctx) =>
    ctx.db
      .query("messages")
      .withIndex("by_thread_created_at", (q) => q.eq("threadId", threadId))
      .collect(),
  );
  return rows.map((row) => ({ messageId: row._id, content, updatedAt: row.updatedAt }));
}

const lock: Change = async (t, chat) =>
  await asBob(t).mutation(api.lockedThreads.lockThread, {
    threadId: chat.threadId,
    lock: LOCK,
    lockedTitle: SEALED,
    bodies: await bodies(t, chat, SEALED),
  });

const unlock: Change = async (t, chat) =>
  await asBob(t).mutation(api.lockedThreads.removeLock, {
    threadId: chat.threadId,
    title: "Walk-in cooler",
    bodies: await bodies(t, chat, "Opened."),
  });

type Job = { text?: string; onSettings?: () => Promise<unknown> };

/** Runs the job that follows a run. Returns the memories it sent. */
async function remember(t: T, chat: Chat, { text = WRITTEN, onSettings }: Job = {}) {
  const sent: { id: string; content: string }[] = [];
  vi.stubGlobal("fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
    if (String(url) === MEMORY_SETTINGS) await onSettings?.();
    if (String(url) === MEMORY_DOCUMENTS) {
      const { customId, content } = JSON.parse(String(init?.body));
      sent.push({ id: customId, content });
    }
    return Response.json({});
  });
  await t.action(internal.inference.finalizeAssistantTurn, {
    assistantId: chat.replyId,
    threadId: chat.threadId,
    streamId: chat.run,
    customerId: "bob",
    model: "Fast",
    isPaid: true,
    incognito: false,
    memoryActive: true,
    memoryContainerTag: "bob",
    usageFactor: 1,
    scaleFreeMessages: false,
    thinking: false,
    search: false,
    latencyMs: 1,
    text,
    latestUserText: QUESTION,
    analyticsInput: [],
  });
  return sent;
}

/** The one memory of a chat's exchange, with `answer` as its reply. */
const memoryOf = ({ replyId }: Chat, answer: string) => [
  { id: `whirl-message-${replyId}`, content: `User:\n${QUESTION}\n\nAssistant:\n${answer}` },
];

beforeEach(() => {
  vi.useFakeTimers();
  // The service's settings go out once per process; each test starts afresh.
  vi.resetModules();
  vi.stubEnv("FES_ACCESS_MODE", "public");
  // Fake, split so the secret scan doesn't read it as a real key.
  vi.stubEnv("SUPERMEMORY_API_KEY", "sm_" + "test-memory");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("the memory of a reply", () => {
  test("is the full text of a finished reply", async () => {
    const t = setup();
    const chat = await seedChat(t);
    await finish(t, chat);
    expect(await remember(t, chat)).toEqual(memoryOf(chat, WRITTEN));
  });

  test("is what was on screen of a stopped reply", async () => {
    const t = setup();
    const chat = await seedChat(t);
    await stop(t, chat);
    expect(await remember(t, chat)).toEqual(memoryOf(chat, ON_SCREEN));
  });

  test("stays the newer reply's when the stopped run ends last", async () => {
    const t = setup();
    const chat = await seedChat(t);
    await stop(t, chat);
    const newer = { ...chat, run: await tryAgain(t, chat) };
    await finish(t, newer, SECOND_ANSWER);
    expect(await remember(t, newer, { text: SECOND_ANSWER })).toEqual(memoryOf(chat, SECOND_ANSWER));
    expect(await remember(t, chat)).toEqual([]);
  });

  test("is not kept for a reply that failed", async () => {
    const t = setup();
    const chat = await seedChat(t);
    const failed = { streamId: chat.run, content: "The model didn't answer. Retry." };
    await t.mutation(internal.streamWatchdog.failTurnForStream, failed);
    expect(await remember(t, chat)).toEqual([]);
  });

  test("is not kept for a locked chat whose reply still names its run", async () => {
    const t = setup();
    const chat = await seedChat(t);
    await finish(t, chat);
    await lock(t, chat);
    await t.run((ctx) => ctx.db.patch(chat.replyId, { streamId: chat.run }));
    expect(await remember(t, chat)).toEqual([]);
  });
});

/** What can happen to an ended reply before its memory is sent. */
const CHANGES: Record<string, Change> = {
  "asked for again": tryAgain,
  removed: (t, { threadId, questionId }) =>
    asBob(t).mutation(api.threads.rollbackToMessage, { threadId, messageId: questionId }),
  locked: lock,
  "locked and opened again": async (t, chat) => {
    await lock(t, chat);
    await unlock(t, chat);
  },
};

describe("no memory is sent of a reply that was", () => {
  test.each(Object.entries(CHANGES))("%s before the job ran", async (_name, change) => {
    const t = setup();
    const chat = await seedChat(t);
    await stop(t, chat);
    await change(t, chat);
    expect(await remember(t, chat)).toEqual([]);
  });

  test.each(Object.entries(CHANGES))("%s right before it is sent", async (_name, change) => {
    const t = setup();
    const chat = await seedChat(t);
    await stop(t, chat);
    const onSettings = vi.fn(() => change(t, chat));
    expect(await remember(t, chat, { onSettings })).toEqual([]);
    expect(onSettings).toHaveBeenCalledTimes(1);
  });
});
