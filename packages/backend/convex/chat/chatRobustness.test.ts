/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";

import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import schema from "../schema";
import { LOCKED_THREAD_TITLE } from "../lockedThreads";
import { ATTACHMENTS_TOO_LONG_ERROR } from "../messageLimits";
import { EMPTY_MESSAGE_ERROR, MAX_MESSAGE_BYTES, MESSAGE_TOO_LONG_ERROR } from "../turns";

/* Chat send path hardening (docs/fes/convex-standard.md section 8):
   - empty or whitespace-only sends and oversize bodies are refused with a
     plain message, before any row is written;
   - a second Retry on a reply that is already running is a no-op (no
     second stream, no second scheduled turn);
   - Stop that lands after the reply finished leaves the finished reply;
   - a locked thread's title never falls back to its (sealed) first message
     and can't be renamed in the clear. */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const BOB = { subject: "bob", issuer: ISSUER, tokenIdentifier: `${ISSUER}|bob` };

function setup() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  return t;
}
type T = ReturnType<typeof setup>;

async function seedThread(
  t: T,
  assistant: { status: "complete" | "error" | "streaming"; content: string },
  thread: { title?: string; locked?: boolean } = {},
) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const threadId = await ctx.db.insert("threads", {
      userId: "bob",
      title: thread.title ?? "Walk-in cooler",
      titleStatus: "ready",
      createdAt: now,
      updatedAt: now,
      ...(thread.locked
        ? {
            lock: {
              version: 1,
              salt: "c2FsdA",
              iterations: 1,
              passwordWrapped: "aXY.d3JhcA",
              recoveryWrapped: "aXY.d3JhcA",
            },
            lockedTitle: "wlk1.aXY.c2VhbGVk",
          }
        : {}),
    });
    await ctx.db.insert("messages", {
      threadId,
      userId: "bob",
      role: "user",
      content: thread.locked ? "wlk1.aXY.c2VhbGVkLXByb21wdA" : "why is the cooler warm",
      ...(thread.locked ? { sealed: true } : {}),
      createdAt: now,
      updatedAt: now,
    });
    const assistantId = await ctx.db.insert("messages", {
      threadId,
      userId: "bob",
      role: "assistant",
      content: assistant.content,
      createdAt: now + 1,
      updatedAt: now + 1,
      status: assistant.status,
      phases: [],
      model: "Fast",
      thinking: false,
      search: false,
    });
    return { threadId, assistantId };
  });
}

const counts = (t: T) =>
  t.run(async (ctx) => ({
    messages: (await ctx.db.query("messages").collect()).length,
    threads: (await ctx.db.query("threads").collect()).length,
    queued: (await ctx.db.query("queuedMessages").collect()).length,
    scheduled: (await ctx.db.system.query("_scheduled_functions").collect()).length,
  }));

describe("send: empty and oversize bodies", () => {
  test.each(["", "   ", "\n\t \n"])("whitespace-only %j is refused, nothing written", async (content) => {
    const t = setup();
    const before = await counts(t);
    await expect(
      t.withIdentity(BOB).mutation(api.messages.sendUserMessage, { content }),
    ).rejects.toThrow(EMPTY_MESSAGE_ERROR);
    expect(await counts(t)).toEqual(before);
  });

  test("a body over the row limit is refused with a plain message", async () => {
    const t = setup();
    const before = await counts(t);
    const content = "a".repeat(MAX_MESSAGE_BYTES + 1);
    await expect(
      t.withIdentity(BOB).mutation(api.messages.sendUserMessage, { content }),
    ).rejects.toThrow(MESSAGE_TOO_LONG_ERROR);
    expect(await counts(t)).toEqual(before);
  });

  test("the limit counts bytes, not characters", async () => {
    const t = setup();
    // 4 bytes each in UTF-8.
    const content = "\u{1F9CA}".repeat(Math.floor(MAX_MESSAGE_BYTES / 4) + 1);
    await expect(
      t.withIdentity(BOB).mutation(api.messages.sendUserMessage, { content }),
    ).rejects.toThrow(MESSAGE_TOO_LONG_ERROR);
  });

  test("text read from attachments counts toward the row limit, on send and on the queue", async () => {
    const t = setup();
    const before = await counts(t);
    // Each file's text is within its own cap; together with the body they
    // can't fit in one row.
    const attachments = [0, 1].map((i) => ({
      id: `att_${i}`,
      name: `notes-${i}.txt`,
      size: 600_000,
      type: "text/plain",
      text: "b".repeat(600_000),
    }));
    await expect(
      t.withIdentity(BOB).mutation(api.messages.sendUserMessage, { content: "summarize these", attachments }),
    ).rejects.toThrow(ATTACHMENTS_TOO_LONG_ERROR);
    const { threadId } = await seedThread(t, { status: "streaming", content: "" });
    await expect(
      t.withIdentity(BOB).mutation(api.messageQueue.enqueue, { threadId, content: "summarize these", attachments }),
    ).rejects.toThrow(ATTACHMENTS_TOO_LONG_ERROR);
    expect((await counts(t)).queued).toBe(before.queued);
    // One of them fits.
    const res = await t
      .withIdentity(BOB)
      .mutation(api.messages.sendUserMessage, { content: "summarize this", attachments: attachments.slice(0, 1) });
    expect(res.threadId).toBeTruthy();
  });

  test("a normal message still sends", async () => {
    const t = setup();
    const res = await t
      .withIdentity(BOB)
      .mutation(api.messages.sendUserMessage, { content: "  ice machine is leaking  " });
    expect(res.threadId).toBeTruthy();
  });

  test("the queue refuses a whitespace-only message too", async () => {
    const t = setup();
    const { threadId } = await seedThread(t, { status: "streaming", content: "" });
    await expect(
      t.withIdentity(BOB).mutation(api.messageQueue.enqueue, { threadId, content: "  " }),
    ).rejects.toThrow(EMPTY_MESSAGE_ERROR);
    expect((await counts(t)).queued).toBe(0);
  });
});

describe("retry and stop races", () => {
  test("a second Retry while the first is running starts nothing new", async () => {
    const t = setup();
    const { threadId, assistantId } = await seedThread(t, { status: "error", content: "boom" });
    const asBob = t.withIdentity(BOB);
    const first = await asBob.mutation(api.messages.resetAssistantMessage, {
      threadId,
      messageId: assistantId,
    });
    const scheduledAfterFirst = (await counts(t)).scheduled;
    const second = await asBob.mutation(api.messages.resetAssistantMessage, {
      threadId,
      messageId: assistantId,
    });
    expect(second.streamId).toBe(first.streamId);
    expect((await counts(t)).scheduled).toBe(scheduledAfterFirst);
    const row = await t.run((ctx) => ctx.db.get(assistantId as Id<"messages">));
    expect(row?.streamId).toBe(first.streamId);
    expect(row?.status).toBe("streaming");
  });

  test("Stop after the reply finished keeps the finished reply", async () => {
    const t = setup();
    const full = "Check the condenser coil. Then the door gasket.";
    const { threadId, assistantId } = await seedThread(t, { status: "complete", content: full });
    await t.withIdentity(BOB).mutation(api.messages.updateAssistantMessage, {
      threadId,
      messageId: assistantId,
      content: "Check the condenser",
      status: "stopped",
    });
    const row = await t.run((ctx) => ctx.db.get(assistantId));
    expect(row?.status).toBe("complete");
    expect(row?.content).toBe(full);
  });

  test("Stop on a running reply still stops it", async () => {
    const t = setup();
    const { threadId, assistantId } = await seedThread(t, { status: "streaming", content: "" });
    await t.withIdentity(BOB).mutation(api.messages.updateAssistantMessage, {
      threadId,
      messageId: assistantId,
      content: "Check the condenser",
      status: "stopped",
    });
    const row = await t.run((ctx) => ctx.db.get(assistantId));
    expect(row?.status).toBe("stopped");
    expect(row?.content).toBe("Check the condenser");
  });
});

describe("a refused or no-op reset never voids an approval", () => {
  const approvedContinuation = (
    t: T,
    threadId: Id<"threads">,
    assistantId: Id<"messages">,
  ) =>
    t.run(async (ctx) => {
      await ctx.db.patch(assistantId, { streamId: "stream-1" });
      return await ctx.db.insert("agentApprovals", {
        userId: "bob",
        threadId,
        assistantId,
        agentKey: "chat",
        agentName: "Chat",
        integration: "Work Orders",
        tool: "create_work_order",
        arguments: "{}",
        status: "approved",
        continuation: "queued",
        continuationStreamId: "stream-1",
        createdAt: Date.now(),
        decidedAt: Date.now(),
      });
    });

  test("a locked chat's reset is refused and its approval stays approved", async () => {
    const t = setup();
    const { threadId, assistantId } = await seedThread(
      t,
      { status: "complete", content: "wlk1.aXY.c2VhbGVk" },
      { locked: true },
    );
    const approvalId = await approvedContinuation(t, threadId, assistantId);
    await expect(
      t.withIdentity(BOB).mutation(api.messages.resetAssistantMessage, {
        threadId,
        messageId: assistantId,
      }),
    ).rejects.toThrow(/locked/i);
    expect((await t.run((ctx) => ctx.db.get(approvalId)))?.status).toBe("approved");
  });

  test("a reset of a reply that is still running hands it back and keeps the approval", async () => {
    const t = setup();
    const { threadId, assistantId } = await seedThread(t, { status: "streaming", content: "" });
    const approvalId = await approvedContinuation(t, threadId, assistantId);
    const result = await t.withIdentity(BOB).mutation(api.messages.resetAssistantMessage, {
      threadId,
      messageId: assistantId,
    });
    expect(result.streamId).toBe("stream-1");
    expect((await t.run((ctx) => ctx.db.get(approvalId)))?.status).toBe("approved");
  });

  test("a locked chat's prompt edit is refused and its approval stays approved", async () => {
    const t = setup();
    const { threadId, assistantId } = await seedThread(
      t,
      { status: "complete", content: "wlk1.aXY.c2VhbGVk" },
      { locked: true },
    );
    const approvalId = await approvedContinuation(t, threadId, assistantId);
    const promptId = await t.run(async (ctx) => {
      const prompt = (await ctx.db.query("messages").collect()).find(
        (row) => row.threadId === threadId && row.role === "user",
      );
      await ctx.db.patch(prompt!._id, { approvalContinuation: approvalId });
      return prompt!._id;
    });
    await expect(
      t.withIdentity(BOB).mutation(api.messages.updateUserMessage, {
        threadId,
        messageId: promptId,
        content: "in the clear",
      }),
    ).rejects.toThrow(/locked/i);
    expect((await t.run((ctx) => ctx.db.get(approvalId)))?.status).toBe("approved");
  });
});

describe("updateAssistantMessage on a locked chat", () => {
  test("is refused and writes nothing (locked replies use lockedThreads.ts)", async () => {
    const t = setup();
    const { threadId, assistantId } = await seedThread(
      t,
      { status: "streaming", content: "" },
      { title: "Locked", locked: true },
    );
    const before = await t.run((ctx) => ctx.db.get(assistantId));
    await expect(
      t.withIdentity(BOB).mutation(api.messages.updateAssistantMessage, {
        threadId,
        messageId: assistantId,
        content: "in the clear",
        status: "complete",
      }),
    ).rejects.toThrow(/locked/i);
    expect(await t.run((ctx) => ctx.db.get(assistantId))).toEqual(before);
  });
});

describe("locked thread titles", () => {
  test("a blank title never falls back to the sealed first message", async () => {
    const t = setup();
    const { threadId } = await seedThread(t, { status: "complete", content: "" }, { title: " ", locked: true });
    const thread = await t.withIdentity(BOB).query(api.threads.getForCurrentUser, { threadId });
    expect(thread?.title).toBe(LOCKED_THREAD_TITLE);
    expect(thread?.title).not.toContain("wlk1");
  });

  test("a plain rename of a locked thread is refused and writes nothing", async () => {
    const t = setup();
    const { threadId } = await seedThread(t, { status: "complete", content: "" }, { title: LOCKED_THREAD_TITLE, locked: true });
    await expect(
      t.withIdentity(BOB).mutation(api.threads.updateThread, { threadId, title: "Real secret name" }),
    ).rejects.toThrow(/locked/i);
    const row = await t.run((ctx) => ctx.db.get(threadId));
    expect(row?.title).toBe(LOCKED_THREAD_TITLE);
  });
});
