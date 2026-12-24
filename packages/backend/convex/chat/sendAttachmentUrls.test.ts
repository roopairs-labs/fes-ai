/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import schema from "../schema";
import { UPLOAD_UNAVAILABLE_MESSAGE } from "../uploads/ownership";

/* A file on a send or a queued send is only ever its storage id, which
   claimUploads checks. A client-supplied `url` or `data` is never kept: with
   no storage id it is refused (the Image tier would otherwise fetch it), and
   with one it is dropped and the URL comes from storage when the message is
   read. Shipped tabs send neither. */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const BOB = { subject: "bob", issuer: ISSUER, tokenIdentifier: `${ISSUER}|bob` };

function setup() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  return t;
}
type T = ReturnType<typeof setup>;

// A send schedules its turn; held timers keep it from running after teardown.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout"] });
});
afterEach(() => {
  vi.useRealTimers();
});

async function seedThread(t: T) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const threadId = await ctx.db.insert("threads", {
      userId: "bob",
      title: "Walk-in cooler",
      titleStatus: "ready",
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.insert("messages", { threadId, userId: "bob", role: "user", content: "hi", createdAt: now, updatedAt: now });
    await ctx.db.insert("messages", {
      threadId,
      userId: "bob",
      role: "assistant",
      content: "hello",
      createdAt: now + 1,
      updatedAt: now + 1,
      status: "complete",
      phases: [],
      model: "Fast",
      thinking: false,
      search: false,
    });
    return threadId;
  });
}

async function upload(t: T): Promise<Id<"_storage">> {
  return await t.run(async (ctx) => {
    const storageId = await ctx.storage.store(new Blob(["png"], { type: "image/png" }));
    await ctx.db.insert("uploads", { storageId, userId: "bob", claimedAt: Date.now() });
    return storageId;
  });
}

const counts = (t: T) =>
  t.run(async (ctx) => ({
    messages: (await ctx.db.query("messages").collect()).length,
    queued: (await ctx.db.query("queuedMessages").collect()).length,
  }));

const image = { id: "a1", name: "part.png", size: 3, type: "image/png" };

describe("a client url or data on an attachment is never kept", () => {
  test.each([
    ["a url to cloud metadata", { url: "http://169.254.169.254/latest/meta-data/" }],
    ["a public url", { url: "https://example.com/part.png" }],
    ["inline data", { data: "data:image/png;base64,AAAA" }],
  ])("send: %s with no storage id is refused, nothing written", async (_label, source) => {
    const t = setup();
    const before = await counts(t);
    await expect(
      t.withIdentity(BOB).mutation(api.messages.sendUserMessage, { content: "what is this", attachments: [{ ...image, ...source }] }),
    ).rejects.toThrow(UPLOAD_UNAVAILABLE_MESSAGE);
    expect(await counts(t)).toEqual(before);
  });

  test("enqueue: a url with no storage id is refused, nothing queued", async () => {
    const t = setup();
    const threadId = await seedThread(t);
    const before = await counts(t);
    await expect(
      t.withIdentity(BOB).mutation(api.messageQueue.enqueue, {
        threadId,
        content: "and this",
        attachments: [{ ...image, url: "http://10.0.0.5/part.png" }],
      }),
    ).rejects.toThrow(UPLOAD_UNAVAILABLE_MESSAGE);
    expect(await counts(t)).toEqual(before);
  });

  test("send: a url or data beside the caller's own storage id is dropped; the storage id is what's kept", async () => {
    const t = setup();
    const storageId = await upload(t);
    const { userMessageId } = await t.withIdentity(BOB).mutation(api.messages.sendUserMessage, {
      content: "what is this",
      attachments: [{ ...image, storageId, url: "http://169.254.169.254/", data: "data:image/png;base64,AAAA" }],
    });
    const row = await t.run((ctx) => ctx.db.get(userMessageId));
    expect(row?.attachments).toEqual([{ ...image, storageId }]);
  });

  test("enqueue: the same, on the queued row", async () => {
    const t = setup();
    const threadId = await seedThread(t);
    // A running reply, so the send waits in the queue.
    await t.run(async (ctx) => {
      const now = Date.now();
      await ctx.db.insert("messages", {
        threadId,
        userId: "bob",
        role: "assistant",
        content: "",
        createdAt: now + 5,
        updatedAt: now + 5,
        status: "streaming",
        phases: [],
        model: "Fast",
        thinking: false,
        search: false,
      });
    });
    const storageId = await upload(t);
    await t.withIdentity(BOB).mutation(api.messageQueue.enqueue, {
      threadId,
      content: "and this",
      attachments: [{ ...image, storageId, url: "https://example.com/elsewhere.png" }],
    });
    const queued = await t.run((ctx) => ctx.db.query("queuedMessages").collect());
    expect(queued).toHaveLength(1);
    expect(queued[0]!.attachments).toEqual([{ ...image, storageId }]);
  });

  test("controls: what tabs send (storage id, text, a skipped reason) still goes through", async () => {
    const t = setup();
    const storageId = await upload(t);
    const doc = { id: "d1", name: "notes.txt", size: 5, type: "text/plain", storageId, text: "hello", skippedReason: "kept" };
    const { userMessageId } = await t.withIdentity(BOB).mutation(api.messages.sendUserMessage, {
      content: "summarize",
      attachments: [doc],
    });
    const row = await t.run((ctx) => ctx.db.get(userMessageId));
    expect(row?.attachments).toEqual([doc]);
  });
});

/* A queued row written before sends kept only storage ids can still carry
   a client's url or data when it drains. Same rule as a send: beside a
   storage id they are dropped; a file that is only a link or inline bytes
   fails the turn the honest way (a stub with no link, the unavailable
   message) and is never fetched. */
describe("a queued row from before the fix, at drain", () => {
  async function queue(t: T, threadId: Id<"threads">, attachments: object[]) {
    await t.run((ctx) =>
      ctx.db.insert("queuedMessages", {
        threadId,
        userId: "bob",
        content: "and this",
        attachments: attachments as never,
        createdAt: Date.now(),
      }),
    );
  }
  const lastTwo = (t: T, threadId: Id<"threads">) =>
    t.run(async (ctx) =>
      (await ctx.db.query("messages").withIndex("by_thread_created_at", (q) => q.eq("threadId", threadId)).collect()).slice(-2),
    );
  const stub = { ...image, skippedReason: UPLOAD_UNAVAILABLE_MESSAGE };

  test.each([
    ["a url to cloud metadata", { url: "http://169.254.169.254/latest/meta-data/" }],
    ["inline data", { data: "data:image/png;base64,AAAA" }],
  ])("%s with no storage id fails the turn with a stub, no reply starts", async (_label, source) => {
    const t = setup();
    const threadId = await seedThread(t);
    await queue(t, threadId, [{ ...image, ...source }]);
    expect(await t.mutation(internal.messageQueue.drain, { threadId })).toBe(false);
    const [user, reply] = await lastTwo(t, threadId);
    expect(user).toMatchObject({ role: "user", content: "and this" });
    expect(user!.attachments).toEqual([stub]);
    expect(reply).toMatchObject({ role: "assistant", status: "error", content: UPLOAD_UNAVAILABLE_MESSAGE });
    expect((await counts(t)).queued).toBe(0);
  });

  test("beside a stored file, the stored file stays linked and only the link-only one is a stub", async () => {
    const t = setup();
    const threadId = await seedThread(t);
    const storageId = await upload(t);
    await queue(t, threadId, [
      { ...image, id: "a0", storageId },
      { ...image, url: "https://example.com/part.png" },
    ]);
    expect(await t.mutation(internal.messageQueue.drain, { threadId })).toBe(false);
    const [user, reply] = await lastTwo(t, threadId);
    expect(user!.attachments).toEqual([{ ...image, id: "a0", storageId }, stub]);
    expect(reply).toMatchObject({ status: "error", content: UPLOAD_UNAVAILABLE_MESSAGE });
  });

  test("a url or data beside a storage id is dropped and the turn is sent", async () => {
    const t = setup();
    const threadId = await seedThread(t);
    const storageId = await upload(t);
    await queue(t, threadId, [{ ...image, storageId, url: "http://169.254.169.254/", data: "data:image/png;base64,AAAA" }]);
    expect(await t.mutation(internal.messageQueue.drain, { threadId })).toBe(true);
    const [user, reply] = await lastTwo(t, threadId);
    expect(user!.attachments).toEqual([{ ...image, storageId }]);
    expect(reply).toMatchObject({ role: "assistant", status: "streaming" });
  });
});
