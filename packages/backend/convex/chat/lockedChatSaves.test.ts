/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import type { Id, TableNames } from "../_generated/dataModel";
import schema from "../schema";

/* A locked chat holds only what its owner's tab sealed. So putting the lock on
   or taking it off waits for every reply that is still being written, and
   putting it on waits for queued messages too. A tab's key opens one lock, and
   once the chat has another one, nothing sealed with that key is saved. */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const BOB = { subject: "bob", issuer: ISSUER, tokenIdentifier: `${ISSUER}|bob` };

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

/** Two finished exchanges. */
async function seedChat(t: T) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const threadId = await ctx.db.insert("threads", {
      userId: "bob",
      title: "Walk-in cooler",
      titleStatus: "ready",
      createdAt: now,
      updatedAt: now,
    });
    const exchange = async (at: number, question: string, answer: string) => {
      const row = { threadId, userId: "bob", createdAt: at, updatedAt: at };
      await ctx.db.insert("messages", { ...row, role: "user", content: question });
      return await ctx.db.insert("messages", {
        ...row,
        createdAt: at + 1,
        role: "assistant",
        content: answer,
        status: "complete",
        phases: [],
        model: "Fast",
      });
    };
    const olderId = await exchange(now, "Why is the walk-in warm?", "Check the door seal.");
    const newestId = await exchange(now + 10, "And the freezer?", "Check the fan.");
    return { threadId, olderId, newestId };
  });
}
type Chat = Awaited<ReturnType<typeof seedChat>>;

const REPLIES = ["olderId", "newestId"] as const;

const threadRow = (t: T, threadId: Id<"threads">) => t.run((ctx) => ctx.db.get(threadId));

const transcript = (t: T, threadId: Id<"threads">) =>
  t.run((ctx) =>
    ctx.db
      .query("messages")
      .withIndex("by_thread_created_at", (q) => q.eq("threadId", threadId))
      .collect(),
  );

/** Every message of a chat as its owner's tab sends it back, with new text. */
const bodies = async (t: T, threadId: Id<"threads">, content: string) =>
  (await transcript(t, threadId)).map((row) => ({ messageId: row._id, content, updatedAt: row.updatedAt }));

const lock = async (t: T, threadId: Id<"threads">) =>
  await asBob(t).mutation(api.lockedThreads.lockThread, {
    threadId,
    lock: LOCK,
    lockedTitle: SEALED,
    bodies: await bodies(t, threadId, SEALED),
  });

const unlock = async (t: T, threadId: Id<"threads">) =>
  await asBob(t).mutation(api.lockedThreads.removeLock, {
    threadId,
    title: "Walk-in cooler",
    bodies: await bodies(t, threadId, "Opened."),
  });

/** Everything stored, so "changes nothing" means nothing at all. */
const everyRow = (t: T) =>
  t.run(async (ctx) => {
    const tables = Object.keys(schema.tables) as TableNames[];
    const rows = await Promise.all(tables.map(async (table) => [table, await ctx.db.query(table).collect()]));
    return Object.fromEntries(rows);
  });

/** Expects `change` to be refused with `message` and to leave every row as it was. */
async function expectRefused(t: T, change: () => Promise<unknown>, message: string) {
  const before = await everyRow(t);
  await expect(change()).rejects.toThrow(message);
  expect(await everyRow(t)).toEqual(before);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("FES_ACCESS_MODE", "public");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("putting a lock on a chat", () => {
  test.each(REPLIES)("waits while a reply is being written again: %s", async (reply) => {
    const t = setup();
    const chat = await seedChat(t);
    const { threadId } = chat;
    const { streamId } = await asBob(t).mutation(api.messages.resetAssistantMessage, {
      threadId,
      messageId: chat[reply],
    });

    await expectRefused(t, () => lock(t, threadId), "Wait for the reply to complete. Then lock this chat.");

    await asBob(t).mutation(api.messages.updateAssistantMessage, {
      threadId,
      messageId: chat[reply],
      streamId,
      status: "stopped",
    });
    await lock(t, threadId);
    expect((await threadRow(t, threadId))?.lock).toEqual(LOCK);
  });

  /** Leaves a message in the chat's queue with no reply running ahead of it. */
  async function leaveQueued(t: T, { threadId, olderId, newestId }: Chat) {
    const bob = asBob(t);
    await bob.mutation(api.messages.resetAssistantMessage, { threadId, messageId: newestId });
    const { queuedId } = await bob.mutation(api.messageQueue.enqueue, { threadId, content: "And the ice machine?" });
    await bob.mutation(api.threads.rollbackToMessage, { threadId, messageId: olderId });
    return queuedId;
  }

  test("waits while a message is queued, and keeps the message", async () => {
    const t = setup();
    const chat = await seedChat(t);
    const { threadId } = chat;
    const queuedId = await leaveQueued(t, chat);

    await expectRefused(
      t,
      () => lock(t, threadId),
      "Wait for your queued messages to send, or remove them. Then lock this chat.",
    );
    const waiting = await asBob(t).query(api.messageQueue.listForThread, { threadId });
    expect(waiting).toMatchObject([{ id: queuedId, content: "And the ice machine?" }]);

    await asBob(t).mutation(api.messageQueue.remove, { queuedId });
    await lock(t, threadId);
    expect((await threadRow(t, threadId))?.lock).toEqual(LOCK);
  });

  test("doesn't wait for a message queued in another chat", async () => {
    const t = setup();
    const { threadId } = await seedChat(t);
    await leaveQueued(t, await seedChat(t));
    await lock(t, threadId);
    expect((await threadRow(t, threadId))?.lock).toEqual(LOCK);
  });
});

describe("taking the lock off a chat", () => {
  test.each(REPLIES)("waits while a reply is being written again: %s", async (reply) => {
    const t = setup();
    const chat = await seedChat(t);
    const { threadId } = chat;
    await lock(t, threadId);
    const revision = await asBob(t).query(api.lockedThreads.transcriptRevisionFor, { threadId });
    const { attemptId } = await asBob(t).mutation(api.lockedThreads.resetLockedTurn, {
      threadId,
      assistantId: chat[reply],
      attempts: true,
      transcriptRevision: revision!,
    });

    await expectRefused(t, () => unlock(t, threadId), "Wait for the reply to complete. Then remove the lock.");

    await asBob(t).mutation(api.lockedThreads.finishLockedTurn, {
      threadId,
      assistantId: chat[reply],
      content: SEALED,
      status: "complete",
      attemptId,
    });
    await unlock(t, threadId);
    expect((await threadRow(t, threadId))?.lock).toBeUndefined();
    const rows = await transcript(t, threadId);
    expect(rows.map((row) => row.content)).toEqual(rows.map(() => "Opened."));
    expect(rows.filter((row) => row.sealed)).toEqual([]);
  });
});

describe("a chat that was locked again", () => {
  type Write = (t: T, chat: Chat, lockId?: string) => Promise<unknown>;

  /** Every way a tab saves something its key has to open later. */
  const WRITES: Record<string, Write> = {
    "a new message": (t, { threadId }, lockId) =>
      asBob(t).mutation(api.lockedThreads.sendLockedMessage, {
        threadId,
        content: SEALED,
        model: "Fast",
        thinking: false,
        attempts: true,
        lockId,
      }),
    "an edited message": async (t, { threadId }, lockId) => {
      const [prompt, reply] = await transcript(t, threadId);
      return await asBob(t).mutation(api.lockedThreads.editLockedMessage, {
        threadId,
        messageId: prompt!._id,
        content: SEALED,
        attempts: true,
        transcriptRevision: (await threadRow(t, threadId))!.transcriptRevision,
        promptUpdatedAt: prompt!.updatedAt,
        replyId: reply!._id,
        replyUpdatedAt: reply!.updatedAt,
        lockId,
      });
    },
    "a reply asked for again": async (t, { threadId, newestId }, lockId) =>
      asBob(t).mutation(api.lockedThreads.resetLockedTurn, {
        threadId,
        assistantId: newestId,
        attempts: true,
        transcriptRevision: (await threadRow(t, threadId))!.transcriptRevision,
        lockId,
      }),
    "a new name": (t, { threadId }, lockId) =>
      asBob(t).mutation(api.lockedThreads.setLockedTitle, { threadId, lockedTitle: SEALED, lockId }),
    "a new password": (t, { threadId }, lockId) =>
      asBob(t).mutation(api.lockedThreads.setLockEnvelope, {
        threadId,
        lock: { ...LOCK, passwordWrapped: "aXY.bmV3" },
        lockId,
      }),
  };

  const lockedChat = async (t: T) => {
    const chat = await seedChat(t);
    await lock(t, chat.threadId);
    return chat;
  };

  test.each(Object.keys(WRITES))("takes %s only with the key to its lock", async (write) => {
    const t = setup();
    const chat = await lockedChat(t);

    await expectRefused(t, () => WRITES[write](t, chat, "b2xk"), "This chat was locked again. Unlock it first.");
    await WRITES[write](t, chat, LOCK.salt);
  });

  test.each(Object.keys(WRITES))("takes %s from a tab that doesn't name its lock yet", async (write) => {
    const t = setup();
    await WRITES[write](t, await lockedChat(t));
  });

  test("a new password keeps the lock's other tabs open", async () => {
    const t = setup();
    const chat = await lockedChat(t);
    await WRITES["a new password"](t, chat, LOCK.salt);
    await WRITES["a new message"](t, chat, LOCK.salt);
  });
});
