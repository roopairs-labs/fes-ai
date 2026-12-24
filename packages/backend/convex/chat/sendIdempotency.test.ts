/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import schema from "../schema";
import { appendUserTurn, CLIENT_SEND_SCAN, CLIENT_SEND_WINDOW_MS } from "../turns";

/* Send idempotency (docs/fes/convex-standard.md section 8): a send or an
   enqueue repeated with the same clientSendId (the same call re-sent
   after a dropped connection; the tab makes a new id per call, so a
   second press is not a repeat) returns the first call's result and
   writes nothing more. Per user, within CLIENT_SEND_WINDOW_MS, found with a
   bounded read on existing indexes. Older tabs send no id: unchanged. */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const identity = (subject: string) => ({ subject, issuer: ISSUER, tokenIdentifier: `${ISSUER}|${subject}` });
const BOB = identity("bob");
const ANN = identity("ann");

/* Scheduled work (the reply, the funnel milestone) isn't under test and
   would otherwise run after the test environment is gone. */
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout"] });
});
afterEach(() => {
  vi.useRealTimers();
});

function setup() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  return t;
}
type T = ReturnType<typeof setup>;

const counts = (t: T) =>
  t.run(async (ctx) => ({
    threads: (await ctx.db.query("threads").collect()).length,
    messages: (await ctx.db.query("messages").collect()).length,
    queued: (await ctx.db.query("queuedMessages").collect()).length,
  }));

/** A thread whose reply is still writing, so an enqueue waits. */
const runningThread = (t: T, userId = "bob") =>
  t.run(async (ctx) => {
    const now = Date.now();
    const threadId = await ctx.db.insert("threads", {
      userId,
      title: "Walk-in cooler",
      titleStatus: "ready",
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.insert("messages", { threadId, userId, role: "user", content: "why", createdAt: now, updatedAt: now });
    await ctx.db.insert("messages", {
      threadId,
      userId,
      role: "assistant",
      content: "",
      status: "streaming",
      createdAt: now + 1,
      updatedAt: now + 1,
    });
    return threadId;
  });

describe("sendUserMessage with a clientSendId", () => {
  test("the same id twice: one turn, the first send's exact ids back", async () => {
    const t = setup();
    const send = () =>
      t.withIdentity(BOB).mutation(api.messages.sendUserMessage, { content: "check the coil", clientSendId: "send-1" });
    const first = await send();
    const after = await counts(t);
    const again = await send();
    expect(again).toEqual(first);
    expect(await counts(t)).toEqual(after);
  });

  test("turns sent in the same millisecond: each repeat gets its own reply and stream", async () => {
    const t = setup();
    // Written as a send writes them (appendUserTurn: user row at `now`,
    // reply at `now + 1`), both in the same ms, so the rows interleave:
    // A user, B user, A reply, B reply. Then one a ms later.
    const { threadId, turns } = await t.run(async (ctx) => {
      const now = Date.now();
      const threadId = await ctx.db.insert("threads", {
        userId: "bob",
        title: "Walk-in cooler",
        titleStatus: "ready",
        createdAt: now,
        updatedAt: now,
      });
      const turns: Record<string, { userMessageId: string; assistantId: string; streamId: string }> = {};
      for (const [sendId, at] of [["same-a", now], ["same-b", now], ["later-c", now + 1]] as const) {
        turns[sendId] = await appendUserTurn(ctx, {
          threadId,
          userId: "bob",
          content: sendId,
          attachments: undefined,
          mentions: undefined,
          skillMentions: undefined,
          options: undefined,
          model: "auto",
          userName: undefined,
          now: at,
          sentAs: { clientSendId: sendId },
        });
      }
      return { threadId, turns };
    });
    const order = await t.run(async (ctx) =>
      (await ctx.db.query("messages").withIndex("by_thread_created_at", (q) => q.eq("threadId", threadId)).collect()).map(
        (row) => row._id as string,
      ),
    );
    const [a, b] = [turns["same-a"], turns["same-b"]];
    expect(order.slice(0, 4)).toEqual([a.userMessageId, b.userMessageId, a.assistantId, b.assistantId]);
    const before = await counts(t);
    for (const sendId of ["same-a", "same-b", "later-c"]) {
      const again = await t
        .withIdentity(BOB)
        .mutation(api.messages.sendUserMessage, { threadId, content: sendId, clientSendId: sendId });
      expect(again).toEqual({ threadId, ...turns[sendId] });
    }
    expect(await counts(t)).toEqual(before);
  });

  test("a reply written before replies carried the id is still found (the first one after the user row)", async () => {
    const t = setup();
    const first = await t.withIdentity(BOB).mutation(api.messages.sendUserMessage, { content: "one", clientSendId: "old" });
    await t.run((ctx) => ctx.db.patch(first.assistantId as Id<"messages">, { clientSendId: undefined }));
    const again = await t.withIdentity(BOB).mutation(api.messages.sendUserMessage, { content: "one", clientSendId: "old" });
    expect(again).toEqual(first);
  });

  test("into an existing thread: the repeat names the same rows", async () => {
    const t = setup();
    const { threadId } = await t.withIdentity(BOB).mutation(api.messages.sendUserMessage, { content: "hi" });
    const send = () =>
      t.withIdentity(BOB).mutation(api.messages.sendUserMessage, { threadId, content: "next", clientSendId: "send-2" });
    const first = await send();
    const again = await send();
    expect(again).toEqual(first);
  });

  test("a different id is a different send", async () => {
    const t = setup();
    const a = await t.withIdentity(BOB).mutation(api.messages.sendUserMessage, { content: "one", clientSendId: "a" });
    const b = await t.withIdentity(BOB).mutation(api.messages.sendUserMessage, { content: "one", clientSendId: "b" });
    expect(b.userMessageId).not.toBe(a.userMessageId);
  });

  test("past the window the id no longer matches: a new send", async () => {
    const t = setup();
    const first = await t.withIdentity(BOB).mutation(api.messages.sendUserMessage, { content: "one", clientSendId: "old" });
    await t.run((ctx) =>
      ctx.db.patch(first.userMessageId as Id<"messages">, { createdAt: Date.now() - CLIENT_SEND_WINDOW_MS - 1_000 }),
    );
    const again = await t.withIdentity(BOB).mutation(api.messages.sendUserMessage, { content: "one", clientSendId: "old" });
    expect(again.userMessageId).not.toBe(first.userMessageId);
  });

  test("no id (an older tab) sends every time, as before", async () => {
    const t = setup();
    const a = await t.withIdentity(BOB).mutation(api.messages.sendUserMessage, { content: "same" });
    const b = await t.withIdentity(BOB).mutation(api.messages.sendUserMessage, { content: "same" });
    expect(b.userMessageId).not.toBe(a.userMessageId);
  });

  test("ids are per user: another user's identical id never collides", async () => {
    const t = setup();
    const bob = await t.withIdentity(BOB).mutation(api.messages.sendUserMessage, { content: "bob's", clientSendId: "shared" });
    const ann = await t.withIdentity(ANN).mutation(api.messages.sendUserMessage, { content: "ann's", clientSendId: "shared" });
    expect(ann.threadId).not.toBe(bob.threadId);
    expect(ann.userMessageId).not.toBe(bob.userMessageId);
  });

  test("a malformed id is refused before anything is written", async () => {
    const t = setup();
    const before = await counts(t);
    await expect(
      t.withIdentity(BOB).mutation(api.messages.sendUserMessage, { content: "x", clientSendId: "x".repeat(65) }),
    ).rejects.toThrow(/out of date/);
    expect(await counts(t)).toEqual(before);
  });

  test("the lookup is bounded: an id buried past CLIENT_SEND_SCAN newer rows is not found", async () => {
    const t = setup();
    const first = await t.withIdentity(BOB).mutation(api.messages.sendUserMessage, { content: "one", clientSendId: "buried" });
    const threadId = first.threadId as Id<"threads">;
    // Five minutes ago (inside the window, outside the send rate limit),
    // then buried under CLIENT_SEND_SCAN newer user rows, also older than
    // the rate limit's minute.
    const fiveMinutesAgo = Date.now() - 5 * 60_000;
    await t.run(async (ctx) => {
      // The turn as it was written then: user row, reply 1 ms later.
      await ctx.db.patch(first.userMessageId as Id<"messages">, { createdAt: fiveMinutesAgo });
      await ctx.db.patch(first.assistantId as Id<"messages">, { createdAt: fiveMinutesAgo + 1 });
      for (let i = 0; i < CLIENT_SEND_SCAN; i += 1) {
        await ctx.db.insert("messages", {
          threadId,
          userId: "bob",
          role: "user",
          content: `later ${i}`,
          createdAt: fiveMinutesAgo + 1_000 + i,
          updatedAt: fiveMinutesAgo + 1_000 + i,
        });
      }
    });
    const again = await t
      .withIdentity(BOB)
      .mutation(api.messages.sendUserMessage, { threadId, content: "one", clientSendId: "buried" });
    // The scan never grows past its budget: past it, this is a new send.
    expect(again.userMessageId).not.toBe(first.userMessageId);
  });

  test("within the scan budget the same id is still found", async () => {
    const t = setup();
    const first = await t.withIdentity(BOB).mutation(api.messages.sendUserMessage, { content: "one", clientSendId: "near" });
    const threadId = first.threadId as Id<"threads">;
    const fiveMinutesAgo = Date.now() - 5 * 60_000;
    await t.run(async (ctx) => {
      // The turn as it was written then: user row, reply 1 ms later.
      await ctx.db.patch(first.userMessageId as Id<"messages">, { createdAt: fiveMinutesAgo });
      await ctx.db.patch(first.assistantId as Id<"messages">, { createdAt: fiveMinutesAgo + 1 });
      for (let i = 0; i < CLIENT_SEND_SCAN - 1; i += 1) {
        await ctx.db.insert("messages", {
          threadId,
          userId: "bob",
          role: "user",
          content: `later ${i}`,
          createdAt: fiveMinutesAgo + 1_000 + i,
          updatedAt: fiveMinutesAgo + 1_000 + i,
        });
      }
    });
    const again = await t
      .withIdentity(BOB)
      .mutation(api.messages.sendUserMessage, { threadId, content: "one", clientSendId: "near" });
    expect(again.userMessageId).toBe(first.userMessageId);
  });
});

describe("messageQueue.enqueue with a clientSendId", () => {
  test("the same id twice while it waits: one queued row, the same queued id", async () => {
    const t = setup();
    const threadId = await runningThread(t);
    const enqueue = () =>
      t.withIdentity(BOB).mutation(api.messageQueue.enqueue, { threadId, content: "then the gasket", clientSendId: "q-1" });
    const first = await enqueue();
    const again = await enqueue();
    expect(again).toEqual(first);
    expect((await counts(t)).queued).toBe(1);
  });

  test("repeated after the drain sent it: the original queued id, sentNow, no second turn", async () => {
    const t = setup();
    const threadId = await runningThread(t);
    const first = await t
      .withIdentity(BOB)
      .mutation(api.messageQueue.enqueue, { threadId, content: "then the gasket", clientSendId: "q-2" });
    // The reply settles (Stop), which drains the queue.
    const reply = await t.run(async (ctx) =>
      (await ctx.db.query("messages").collect()).find((row) => row.role === "assistant" && row.threadId === threadId),
    );
    await t.withIdentity(BOB).mutation(api.messages.updateAssistantMessage, {
      threadId,
      messageId: reply!._id,
      status: "stopped",
    });
    const sentRows = await t.run(async (ctx) =>
      (await ctx.db.query("messages").collect()).filter((row) => row.clientSendId === "q-2"),
    );
    // One turn: its user row (with queuedFrom) and its reply, both stamped.
    expect(sentRows.map((row) => row.role)).toEqual(["user", "assistant"]);
    expect(sentRows[0].queuedFrom).toBe(first.queuedId);
    const before = await counts(t);
    const again = await t
      .withIdentity(BOB)
      .mutation(api.messageQueue.enqueue, { threadId, content: "then the gasket", clientSendId: "q-2" });
    expect(again).toEqual({ queuedId: first.queuedId, sentNow: true });
    expect(await counts(t)).toEqual(before);
  });

  async function failedQueuedTurn(t: T, clientSendId: string) {
    const threadId = await runningThread(t);
    const storageId = await t.run(async (ctx) => {
      const id = await ctx.storage.store(new Blob(["png"], { type: "image/png" }));
      await ctx.db.insert("uploads", { storageId: id, userId: "bob", claimedAt: Date.now() });
      return id;
    });
    const args = {
      threadId,
      content: "and this photo",
      attachments: [{ id: "a1", name: "part.png", size: 3, type: "image/png", storageId }],
      clientSendId,
    };
    const first = await t.withIdentity(BOB).mutation(api.messageQueue.enqueue, args);
    expect(first.sentNow).toBe(false);
    // The file goes while the turn waits, so the drain fails it (no reply starts).
    await t.run((ctx) => ctx.storage.delete(storageId));
    const reply = await t.run(async (ctx) =>
      (await ctx.db.query("messages").collect()).find((row) => row.role === "assistant" && row.threadId === threadId),
    );
    await t.withIdentity(BOB).mutation(api.messages.updateAssistantMessage, {
      threadId,
      messageId: reply!._id,
      status: "stopped",
    });
    return { first, args };
  }

  test("repeated after the drain failed it: the original queued id, sentNow false, nothing written", async () => {
    const t = setup();
    const { first, args } = await failedQueuedTurn(t, "q-fail");
    const rows = await t.run(async (ctx) =>
      (await ctx.db.query("messages").collect()).filter((row) => row.clientSendId === "q-fail"),
    );
    // The failed turn: its user row and its failed reply, both stamped, no stream.
    expect(rows.map((row) => [row.role, row.status, row.streamId])).toEqual([
      ["user", undefined, undefined],
      ["assistant", "error", undefined],
    ]);
    const before = await counts(t);
    const again = await t.withIdentity(BOB).mutation(api.messageQueue.enqueue, args);
    expect(again).toEqual({ queuedId: first.queuedId, sentNow: false });
    expect(await counts(t)).toEqual(before);
  });

  test("a turn failed before failed replies carried the id still reads as not sent", async () => {
    const t = setup();
    const { first, args } = await failedQueuedTurn(t, "q-old");
    await t.run(async (ctx) => {
      const failed = (await ctx.db.query("messages").collect()).find(
        (row) => row.role === "assistant" && row.clientSendId === "q-old",
      );
      await ctx.db.patch(failed!._id, { clientSendId: undefined });
    });
    const again = await t.withIdentity(BOB).mutation(api.messageQueue.enqueue, args);
    expect(again).toEqual({ queuedId: first.queuedId, sentNow: false });
  });

  test("no id (an older tab) queues every time, as before", async () => {
    const t = setup();
    const threadId = await runningThread(t);
    await t.withIdentity(BOB).mutation(api.messageQueue.enqueue, { threadId, content: "a" });
    await t.withIdentity(BOB).mutation(api.messageQueue.enqueue, { threadId, content: "a" });
    expect((await counts(t)).queued).toBe(2);
  });
});
