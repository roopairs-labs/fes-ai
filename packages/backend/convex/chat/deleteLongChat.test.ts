/// <reference types="vite/client" />
import { PersistentTextStreaming } from "@convex-dev/persistent-text-streaming";
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, components } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import schema from "../schema";

/* Deleting a chat, or clearing an incognito one, works at any size. A
   transaction may read 16 MiB, one message can be 1 MB, and a delete counts
   the row it removes a second time. */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const ANN = { subject: "ann", issuer: ISSUER, tokenIdentifier: `${ISSUER}|ann` };
const MANUAL = "m".repeat(1_000_000);
const streams = new PersistentTextStreaming(components.persistentTextStreaming);

function setup() {
  const t = convexTest({ schema, modules, transactionLimits: true });
  streaming.register(t);
  return t;
}
type T = ReturnType<typeof setup>;

const newChat = (t: T, fields: { incognito?: boolean } = {}) =>
  t.run(async (ctx) =>
    ctx.db.insert("threads", { userId: "ann", title: "Walk-in cooler", createdAt: 1, updatedAt: 1, ...fields }),
  );

/** One row per transaction, so the fixture can be larger than one allows. */
async function addMessages(t: T, threadId: Id<"threads">, count: number, content: string) {
  for (let i = 0; i < count; i += 1) {
    await t.run(async (ctx) => {
      await ctx.db.insert("messages", {
        threadId,
        userId: "ann",
        role: "user",
        content,
        createdAt: i,
        updatedAt: i,
      });
    });
  }
}

/** A reply whose text is also in the stream store, with a document and a page. */
async function addReply(t: T, threadId: Id<"threads">) {
  return await t.run(async (ctx) => {
    const streamId = await streams.createStream(ctx);
    const row = { threadId, userId: "ann", updatedAt: 1, status: "complete" as const };
    await ctx.db.insert("messages", { ...row, role: "assistant", content: "Check the fan.", createdAt: 1, streamId });
    await ctx.db.insert("documents", {
      ...row,
      title: "Checklist",
      contentId: await ctx.db.insert("documentContents", { content: "Check the fan." }),
    });
    await ctx.db.insert("htmlArtifacts", {
      ...row,
      title: "Chart",
      kind: "full",
      contentId: await ctx.db.insert("htmlArtifactContents", { content: "<p>Fan</p>" }),
    });
    return streamId;
  });
}

const TABLES = ["threads", "messages", "documents", "documentContents", "htmlArtifacts", "htmlArtifactContents"] as const;

/** How many rows each table still holds, counted one row per transaction. */
async function left(t: T) {
  const counts: Record<string, number> = {};
  for (const table of TABLES) {
    let after = 0;
    for (;;) {
      const next = await t.run(async (ctx) => {
        const row = await ctx.db.query(table).withIndex("by_creation_time", (q) => q.gt("_creationTime", after)).first();
        return row?._creationTime ?? null;
      });
      if (next === null) break;
      counts[table] = (counts[table] ?? 0) + 1;
      after = next;
    }
  }
  return counts;
}

const settle = (t: T) => t.finishAllScheduledFunctions(vi.runAllTimers);

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("deleting a chat larger than one transaction can read", () => {
  test("removes all of it, and it leaves the chat list at once", async () => {
    const t = setup();
    const ann = t.withIdentity(ANN);
    const threadId = await newChat(t);
    await addReply(t, threadId);
    await addMessages(t, threadId, 17, MANUAL);

    await ann.mutation(api.threads.deleteThread, { threadId });

    expect(await ann.query(api.threads.getForCurrentUser, { threadId })).toBeNull();
    await settle(t);
    expect(await left(t)).toEqual({});
  });

  test("a short chat is gone in one step", async () => {
    const t = setup();
    const threadId = await newChat(t);
    await addMessages(t, threadId, 12, "It reads 50F.");

    await t.withIdentity(ANN).mutation(api.threads.deleteThread, { threadId });

    expect(await left(t)).toEqual({});
  });
});

describe("clearing incognito chats", () => {
  test("one large chat doesn't keep the others", async () => {
    const t = setup();
    const large = await newChat(t, { incognito: true });
    await addMessages(t, large, 17, MANUAL);
    const streamId = await addReply(t, await newChat(t, { incognito: true }));

    await t.withIdentity(ANN).mutation(api.threads.purgeIncognito, {});
    await settle(t);

    expect(await left(t)).toEqual({});
    await expect(t.run((ctx) => streams.getStreamBody(ctx, streamId))).rejects.toThrow("Stream not found");
  });

  test("a large chat's uploaded file goes with it", async () => {
    const t = setup();
    const threadId = await newChat(t, { incognito: true });
    const storageId = await t.run(async (ctx) => {
      const id = await ctx.storage.store(new Blob(["manual"], { type: "text/plain" }));
      await ctx.db.insert("uploads", { storageId: id, userId: "ann", claimedAt: 1, attachedAt: 1, threadIds: [threadId] });
      await ctx.db.insert("messages", {
        threadId,
        userId: "ann",
        role: "user",
        content: "Here is the manual.",
        attachments: [{ id: "a", name: "manual.txt", size: 6, type: "text/plain", storageId: id }],
        createdAt: 0,
        updatedAt: 0,
      });
      return id;
    });
    await addMessages(t, threadId, 9, MANUAL);

    await t.withIdentity(ANN).mutation(api.threads.purgeIncognito, { threadId });
    await settle(t);

    expect(await t.run((ctx) => ctx.db.system.get(storageId))).toBeNull();
    expect(await t.run((ctx) => ctx.db.query("uploads").collect())).toEqual([]);
  });
});
