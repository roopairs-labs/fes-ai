/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";

import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import schema from "../schema";
import { LOCKED_THREAD_TITLE } from "../lockedThreads";
import {
  ATTACHMENTS_TOO_LONG_ERROR,
  BRANCH_TOO_LARGE_ERROR,
  copiedRowFits,
  EDIT_TOO_LONG_ERROR,
  editedRowProblem,
  MAX_DOCUMENT_BYTES,
  messageRowBytes,
  newMessageRowProblem,
  QUEUED_TOO_LARGE_MESSAGE,
} from "../messageLimits";
import { failedQueuedReplyRow, failedQueuedUserRow, SHORTENED_NOTE } from "../messageQueue";
import { UPLOAD_UNAVAILABLE_MESSAGE } from "../uploads/ownership";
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

describe("updateAssistantMessage is Stop and nothing else", () => {
  test("any status but stopped is refused by the validator, nothing written", async () => {
    const t = setup();
    const { threadId, assistantId } = await seedThread(t, { status: "streaming", content: "" });
    const before = await t.run((ctx) => ctx.db.get(assistantId));
    for (const status of ["complete", "error", "streaming"]) {
      await expect(
        t.withIdentity(BOB).mutation(api.messages.updateAssistantMessage, {
          threadId,
          messageId: assistantId,
          content: "x",
          status,
        } as never),
      ).rejects.toThrow(/Validator error/);
    }
    expect(await t.run((ctx) => ctx.db.get(assistantId))).toEqual(before);
  });

  test("phases are refused with a validator error naming them, nothing written", async () => {
    const t = setup();
    const { threadId, assistantId } = await seedThread(t, { status: "streaming", content: "" });
    const before = await t.run((ctx) => ctx.db.get(assistantId));
    await expect(
      t.withIdentity(BOB).mutation(api.messages.updateAssistantMessage, {
        threadId,
        messageId: assistantId,
        status: "stopped",
        phases: [{ kind: "search", query: "vans", sources: 0 }],
      } as never),
    ).rejects.toThrow(/phases/);
    expect(await t.run((ctx) => ctx.db.get(assistantId))).toEqual(before);
  });

  test("a stop with no content (the retired legacy shape) keeps what the row has", async () => {
    const t = setup();
    const { threadId, assistantId } = await seedThread(t, { status: "streaming", content: "partial" });
    await t.withIdentity(BOB).mutation(api.messages.updateAssistantMessage, {
      threadId,
      messageId: assistantId,
      status: "stopped",
    });
    const row = await t.run((ctx) => ctx.db.get(assistantId));
    expect(row?.status).toBe("stopped");
    expect(row?.content).toBe("partial");
  });

  test("frozen text over the message limit is refused, nothing written", async () => {
    const t = setup();
    const { threadId, assistantId } = await seedThread(t, { status: "streaming", content: "" });
    await expect(
      t.withIdentity(BOB).mutation(api.messages.updateAssistantMessage, {
        threadId,
        messageId: assistantId,
        content: "x".repeat(1_000_001),
        status: "stopped",
      }),
    ).rejects.toThrow(/too long/i);
    expect((await t.run((ctx) => ctx.db.get(assistantId)))?.status).toBe("streaming");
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
        status: "stopped",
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

describe("the row limit counts the whole row, on every write", () => {
  /** A text attachment carrying `chars` of extracted text. */
  const textFile = (chars: number, id = "att_1") => ({
    id,
    name: `${id}.txt`,
    size: chars,
    type: "text/plain",
    text: "b".repeat(chars),
  });
  /** A user row in Bob's chat, written as older code could have. */
  const seedUserRow = (t: T, threadId: Id<"threads">, fields: { content: string; attachments?: ReturnType<typeof textFile>[] }) =>
    t.run(async (ctx) => {
      const now = Date.now();
      return await ctx.db.insert("messages", { threadId, userId: "bob", role: "user", createdAt: now, updatedAt: now, ...fields });
    });

  test("every stored field counts, not only the body and files", () => {
    const row = { content: "a".repeat(999_900), integrations: [{ name: "x".repeat(200) }] };
    expect(newMessageRowProblem({ content: row.content })).toBeNull();
    expect(newMessageRowProblem(row)).toBe(ATTACHMENTS_TOO_LONG_ERROR);
    expect(newMessageRowProblem({ content: "a".repeat(1_000_001) })).toBe(MESSAGE_TOO_LONG_ERROR);
    // Convex's own count, system fields included (an estimate until written).
    expect(messageRowBytes({ content: "hi" })).toBe(2 + "content".length + 1 + 2 + 2 + 38 + 23);
  });

  test("an edit is refused only when the row grows past the limit", () => {
    const before = { content: "short", attachments: [textFile(990_000)] };
    expect(editedRowProblem(before, { ...before, content: "a".repeat(20_000) })).toBe(EDIT_TOO_LONG_ERROR);
    expect(editedRowProblem(before, { ...before, content: "a".repeat(1_000_001) })).toBe(MESSAGE_TOO_LONG_ERROR);
    // An older row already over the send limit can still be shortened.
    const legacy = { content: "a".repeat(40_000), attachments: [textFile(990_000)] };
    expect(editedRowProblem(legacy, { ...legacy, content: "fixed it" })).toBeNull();
  });

  test("a copy is held to the document limit, not the send limit", () => {
    expect(copiedRowFits({ content: "a".repeat(1_040_000) })).toBe(true);
    expect(copiedRowFits({ content: "a".repeat(MAX_DOCUMENT_BYTES) })).toBe(false);
  });

  test("an edit that grows past the limit is refused with the plain message, nothing saved", async () => {
    const t = setup();
    const { threadId } = await seedThread(t, { status: "complete", content: "done" });
    const messageId = await seedUserRow(t, threadId, { content: "summarize", attachments: [textFile(600_000)] });
    await expect(
      t.withIdentity(BOB).mutation(api.messages.updateUserMessage, { threadId, messageId, content: "a".repeat(500_000) }),
    ).rejects.toThrow(EDIT_TOO_LONG_ERROR);
    expect((await t.run((ctx) => ctx.db.get(messageId)))?.content).toBe("summarize");
    // A small edit still saves.
    await t.withIdentity(BOB).mutation(api.messages.updateUserMessage, { threadId, messageId, content: "summarize, briefly" });
    expect((await t.run((ctx) => ctx.db.get(messageId)))?.content).toBe("summarize, briefly");
  });

  test("an edit that only shortens a row older code left over the limit still saves", async () => {
    const t = setup();
    const { threadId } = await seedThread(t, { status: "complete", content: "done" });
    const messageId = await seedUserRow(t, threadId, { content: "a".repeat(40_000), attachments: [textFile(990_000)] });
    await t.withIdentity(BOB).mutation(api.messages.updateUserMessage, { threadId, messageId, content: "summarize" });
    expect((await t.run((ctx) => ctx.db.get(messageId)))?.content).toBe("summarize");
  });

  test("a branch copies a row over the send limit that was valid when written", async () => {
    const t = setup();
    const { threadId } = await seedThread(t, { status: "complete", content: "done" });
    const messageId = await seedUserRow(t, threadId, { content: "a".repeat(40_000), attachments: [textFile(990_000)] });
    const branch = await t.withIdentity(BOB).mutation(api.threads.branchThread, { threadId, messageId });
    const copied = await t.run((ctx) =>
      ctx.db
        .query("messages")
        .withIndex("by_thread_created_at", (q) => q.eq("threadId", branch.threadId))
        .collect(),
    );
    expect(copied.some((row) => row.attachments?.[0]?.text?.length === 990_000)).toBe(true);
    expect(BRANCH_TOO_LARGE_ERROR).toMatch(/too large to copy/);
  });

  test("a queued turn queued under the limit sends even if its row ends up a little over it", async () => {
    const t = setup();
    const { threadId } = await seedThread(t, { status: "complete", content: "done" });
    await t.run((ctx) =>
      ctx.db.insert("queuedMessages", {
        threadId,
        userId: "bob",
        content: "a".repeat(40_000),
        attachments: [textFile(990_000)],
        createdAt: Date.now(),
      }),
    );
    expect(await t.mutation(internal.messageQueue.drain, { threadId })).toBe(true);
    const last = await t.run(async (ctx) =>
      (await ctx.db.query("messages").withIndex("by_thread_created_at", (q) => q.eq("threadId", threadId)).collect()).at(-1),
    );
    expect(last?.status).not.toBe("error");
  });

  test("a queued turn whose row can't be written fails with the plain message, files kept without their text", async () => {
    const t = setup();
    const { threadId } = await seedThread(t, { status: "complete", content: "done" });
    // Just under the document limit as queued (older code, no row check);
    // the user row it becomes adds `role` and `updatedAt` and goes over.
    const base = { threadId, userId: "bob", content: "", createdAt: Date.now() };
    const overhead = messageRowBytes({ ...base, attachments: [textFile(0)] });
    const queued = { ...base, attachments: [textFile(MAX_DOCUMENT_BYTES - overhead - 10)] };
    expect(messageRowBytes(queued)).toBeLessThanOrEqual(MAX_DOCUMENT_BYTES);
    await t.run((ctx) => ctx.db.insert("queuedMessages", queued));
    // Not thrown inside the drain: the turn fails and the queue moves on.
    expect(await t.mutation(internal.messageQueue.drain, { threadId })).toBe(false);
    const rows = await t.run(async (ctx) =>
      (await ctx.db.query("messages").withIndex("by_thread_created_at", (q) => q.eq("threadId", threadId)).collect()).slice(-2),
    );
    expect(rows[0]?.role).toBe("user");
    expect(rows[0]?.attachments?.[0]).toMatchObject({ name: "att_1.txt", skippedReason: QUEUED_TOO_LARGE_MESSAGE });
    expect(rows[0]?.attachments?.[0]?.text).toBeUndefined();
    expect(rows[1]).toMatchObject({ role: "assistant", status: "error", content: QUEUED_TOO_LARGE_MESSAGE });
    expect((await counts(t)).queued).toBe(0);
  });
});

describe("a failed queued turn's row always fits, and the queue always moves on", () => {
  const file = (i: number, extra: Record<string, unknown> = {}) => ({
    id: `att_${i}`,
    name: `file-${i}.txt`,
    size: 1,
    type: "text/plain",
    ...extra,
  });
  const next = (content: string) => ({ threadId: "t" as Id<"threads">, userId: "bob", content });
  const fits = (row: object) => messageRowBytes(row) <= MAX_DOCUMENT_BYTES;

  test("degrades in steps: as is, then without text, then links, then a shortened body (links kept), then stubs, then no files", () => {
    const reply = QUEUED_TOO_LARGE_MESSAGE;
    const small = failedQueuedUserRow(next("hi"), { attachments: [file(1, { skippedReason: reply })], reply }, 1);
    expect(small.attachments[0]).toMatchObject({ name: "file-1.txt" });
    expect(small.content).toBe("hi");

    // Stubs drop a big stored copy reference (a data URL here) and fit.
    const withUrl = failedQueuedUserRow(next("hi"), { attachments: [file(1, { url: "u".repeat(MAX_DOCUMENT_BYTES) })], reply }, 1);
    expect(withUrl.attachments[0]).toEqual({ id: "att_1", name: "file-1.txt", size: 1, type: "text/plain", skippedReason: reply });
    expect(withUrl.content).toBe("hi");

    // The text read from a file goes first; its stored copy stays linked.
    const stored = "kg2storedfile00000000000000000a" as Id<"_storage">;
    const withText = failedQueuedUserRow(
      next("a".repeat(MAX_DOCUMENT_BYTES - 50_000)),
      { attachments: [file(1, { storageId: stored, text: "t".repeat(60_000) })], reply },
      1,
    );
    expect(withText.attachments[0]).toEqual({ id: "att_1", name: "file-1.txt", size: 1, type: "text/plain", storageId: stored });
    expect(withText.content).toBe("a".repeat(MAX_DOCUMENT_BYTES - 50_000));

    // The body is cut short before a stored copy is let go.
    const keptLink = failedQueuedUserRow(next("a".repeat(MAX_DOCUMENT_BYTES)), { attachments: [file(1, { storageId: stored })], reply }, 1);
    expect(keptLink.content.endsWith(SHORTENED_NOTE)).toBe(true);
    expect(keptLink.attachments[0]).toMatchObject({ storageId: stored });
    expect(fits(keptLink)).toBe(true);

    // A body at the document limit is cut short, with the note.
    const longBody = failedQueuedUserRow(next("a".repeat(MAX_DOCUMENT_BYTES)), { attachments: [file(1)], reply }, 1);
    expect(longBody.content.endsWith(SHORTENED_NOTE)).toBe(true);
    expect(longBody.attachments).toHaveLength(1);
    expect(fits(longBody)).toBe(true);

    // So many files that even their stubs fill the row: none are kept.
    const many = Array.from({ length: 6000 }, (_, i) => file(i, { name: `${"n".repeat(150)}-${i}` }));
    const crowded = failedQueuedUserRow(next("a".repeat(500_000)), { attachments: many, reply }, 1);
    expect(crowded.attachments).toHaveLength(0);
    expect(crowded.content.endsWith(SHORTENED_NOTE)).toBe(true);
    expect(fits(crowded)).toBe(true);

    // The reply row is sized too, with a plain fallback.
    expect(failedQueuedReplyRow(next("x"), reply, "Fast", 1).content).toBe(reply);
    expect(fits(failedQueuedReplyRow(next("x"), "r".repeat(MAX_DOCUMENT_BYTES), "Fast", 1))).toBe(true);

    // A cut never splits a character.
    const emoji = failedQueuedUserRow(next("\u{1F9CA}".repeat(MAX_DOCUMENT_BYTES / 4)), { attachments: [], reply }, 1);
    expect(emoji.content).not.toContain("\uFFFD");
    expect(fits(emoji)).toBe(true);
  });

  test("a near-limit legacy queued row whose fallback would exceed 1 MiB settles as a failed turn; the next one sends", async () => {
    const t = setup();
    const { threadId } = await seedThread(t, { status: "complete", content: "done" });
    // 50 files without text, and a body that takes the queued row to just
    // under the document limit. The user row adds `role` and `updatedAt`
    // (over), and the fallback adds a reason to every file (further over).
    const attachments = Array.from({ length: 50 }, (_, i) => file(i));
    const base = { threadId, userId: "bob", content: "", attachments, createdAt: Date.now() };
    const queued = { ...base, content: "a".repeat(MAX_DOCUMENT_BYTES - messageRowBytes(base) - 10) };
    expect(messageRowBytes(queued)).toBeLessThanOrEqual(MAX_DOCUMENT_BYTES);
    expect(
      messageRowBytes({ ...queued, role: "user", updatedAt: 1, attachments: attachments.map((a) => ({ ...a, skippedReason: QUEUED_TOO_LARGE_MESSAGE })) }),
    ).toBeGreaterThan(MAX_DOCUMENT_BYTES);
    await t.run(async (ctx) => {
      await ctx.db.insert("queuedMessages", queued);
      await ctx.db.insert("queuedMessages", { threadId, userId: "bob", content: "and the walk-in?", createdAt: Date.now() + 1 });
    });

    // Never throws; the failed turn is written and the next message sends.
    expect(await t.mutation(internal.messageQueue.drain, { threadId })).toBe(true);
    const rows = await t.run((ctx) =>
      ctx.db.query("messages").withIndex("by_thread_created_at", (q) => q.eq("threadId", threadId)).collect(),
    );
    const failedUser = rows.find((row) => row.role === "user" && row.content.endsWith(SHORTENED_NOTE));
    expect(failedUser?.attachments).toHaveLength(50);
    expect(failedUser?.attachments?.[0]).toMatchObject({ name: "file-0.txt", skippedReason: QUEUED_TOO_LARGE_MESSAGE });
    expect(rows.some((row) => row.role === "assistant" && row.status === "error" && row.content === QUEUED_TOO_LARGE_MESSAGE)).toBe(true);
    expect(rows.some((row) => row.role === "user" && row.content === "and the walk-in?")).toBe(true);
    expect((await counts(t)).queued).toBe(0);
  });

  test("the send id is counted when the row is sized: a near-cap failure with a 64-char clientSendId still fits and keeps it", async () => {
    const reply = QUEUED_TOO_LARGE_MESSAGE;
    const clientSendId = "c".repeat(64);
    const stamped = {
      ...next("a".repeat(MAX_DOCUMENT_BYTES)),
      _id: "q".repeat(32) as Id<"queuedMessages">,
      clientSendId,
    };
    const attachments = Array.from({ length: 50 }, (_, i) => file(i));
    const row = failedQueuedUserRow(stamped, { attachments, reply }, 1);
    expect(row).toMatchObject({ clientSendId, queuedFrom: stamped._id });
    expect(row.content.endsWith(SHORTENED_NOTE)).toBe(true);
    expect(fits(row)).toBe(true);
    // Cut to the cap with the stamp in it: the old after-the-fact spread
    // would have pushed the same body over.
    const { clientSendId: _c, queuedFrom: _q, ...unstamped } = row as typeof row & { clientSendId?: string; queuedFrom?: string };
    expect(messageRowBytes(unstamped)).toBeGreaterThan(MAX_DOCUMENT_BYTES - 200);
  });

  test("a near-cap queued row with a 64-char clientSendId fails as a turn that keeps its id; the next one sends", async () => {
    const t = setup();
    const { threadId } = await seedThread(t, { status: "complete", content: "done" });
    const clientSendId = "c".repeat(64);
    const attachments = Array.from({ length: 50 }, (_, i) => file(i));
    const base = { threadId, userId: "bob", content: "", attachments, clientSendId, createdAt: Date.now() };
    const queued = { ...base, content: "a".repeat(MAX_DOCUMENT_BYTES - messageRowBytes(base) - 10) };
    const queuedId = await t.run(async (ctx) => {
      const id = await ctx.db.insert("queuedMessages", queued);
      await ctx.db.insert("queuedMessages", { threadId, userId: "bob", content: "and the walk-in?", createdAt: Date.now() + 1 });
      return id;
    });

    expect(await t.mutation(internal.messageQueue.drain, { threadId })).toBe(true);
    const rows = await t.run((ctx) =>
      ctx.db.query("messages").withIndex("by_thread_created_at", (q) => q.eq("threadId", threadId)).collect(),
    );
    const failedUser = rows.find((row) => row.role === "user" && row.content.endsWith(SHORTENED_NOTE));
    expect(failedUser).toMatchObject({ clientSendId, queuedFrom: queuedId });
    const { _id: _id, _creationTime: _ct, ...stored } = failedUser!;
    expect(fits(stored)).toBe(true);
    expect(rows.some((row) => row.role === "assistant" && row.status === "error" && row.content === QUEUED_TOO_LARGE_MESSAGE)).toBe(true);
    expect(rows.some((row) => row.role === "user" && row.content === "and the walk-in?")).toBe(true);
    expect((await counts(t)).queued).toBe(0);
  });

  test("a near-limit legacy queued row with one missing file keeps the two valid files linked, attached and safe from the sweep", async () => {
    const t = setup();
    const { threadId } = await seedThread(t, { status: "complete", content: "done" });
    const { valid, lost } = await t.run(async (ctx) => {
      const valid = [
        await ctx.storage.store(new Blob(["first"])),
        await ctx.storage.store(new Blob(["second"])),
      ];
      const lost = await ctx.storage.store(new Blob(["gone"]));
      await ctx.storage.delete(lost);
      for (const storageId of valid) {
        await ctx.db.insert("uploads", { storageId, userId: "bob", claimedAt: 1, queuedHolds: 1, threadIds: [] });
      }
      const attachments: Array<ReturnType<typeof file> & { storageId: Id<"_storage">; text?: string }> = [
        file(1, { storageId: valid[0], size: 30_000, text: "" }) as never,
        file(2, { storageId: lost, size: 5 }) as never,
        file(3, { storageId: valid[1], size: 30_000, text: "" }) as never,
      ];
      const base = { threadId, userId: "bob", content: "a".repeat(960_000), attachments, createdAt: Date.now() };
      // About 58 KB of text read from the two valid files takes the queued
      // row to just under the limit; written back with its failure reason,
      // the row would not fit.
      const room = MAX_DOCUMENT_BYTES - messageRowBytes(base) - 10;
      attachments[0]!.text = "b".repeat(Math.floor(room / 2));
      attachments[2]!.text = "c".repeat(Math.floor(room / 2));
      expect(messageRowBytes(base)).toBeLessThanOrEqual(MAX_DOCUMENT_BYTES);
      expect(messageRowBytes(base)).toBeGreaterThan(MAX_DOCUMENT_BYTES - 100);
      await ctx.db.insert("queuedMessages", base);
      return { valid, lost };
    });

    await t.mutation(internal.messageQueue.drain, { threadId });
    expect((await counts(t)).queued).toBe(0);
    const rows = await t.run((ctx) =>
      ctx.db.query("messages").withIndex("by_thread_created_at", (q) => q.eq("threadId", threadId)).collect(),
    );
    const failedUser = rows.find((row) => row.role === "user" && row.attachments?.length === 3)!;
    // Nothing had to be cut from the body: dropping the read text was enough.
    expect(failedUser.content).toBe("a".repeat(960_000));
    expect(failedUser.attachments).toEqual([
      { id: "att_1", name: "file-1.txt", size: 30_000, type: "text/plain", storageId: valid[0] },
      { id: "att_2", name: "file-2.txt", size: 5, type: "text/plain", skippedReason: UPLOAD_UNAVAILABLE_MESSAGE },
      { id: "att_3", name: "file-3.txt", size: 30_000, type: "text/plain", storageId: valid[1] },
    ]);
    expect(failedUser.attachments!.some((attachment) => attachment.storageId === lost)).toBe(false);
    expect(rows.some((row) => row.role === "assistant" && row.status === "error" && row.content === UPLOAD_UNAVAILABLE_MESSAGE)).toBe(true);
    const uploads = await t.run((ctx) => ctx.db.query("uploads").collect());
    for (const storageId of valid) {
      const upload = uploads.find((row) => row.storageId === storageId)!;
      expect(upload.attachedAt).toBeTypeOf("number");
      expect(upload.threadIds).toEqual([threadId]);
      expect(upload.queuedHolds ?? 0).toBe(0);
    }

    // The sweep keeps both valid files: the chat's message links them.
    await t.mutation(internal.uploads.ownership.sweepOrphans, {});
    const kept = await t.run(async (ctx) => Promise.all(valid.map((id) => ctx.db.system.get(id))));
    expect(kept.every((row) => row !== null)).toBe(true);
  });
});
