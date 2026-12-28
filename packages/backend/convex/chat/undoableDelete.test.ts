/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import schema from "../schema";

/* A chat its owner deleted is gone from every list, search and link at once,
   and for good even when the tab that deleted it never comes back. */

const modules = import.meta.glob("/convex/**/*.ts");
const MINUTE = 60_000;
const PAGE = { paginationOpts: { numItems: 10, cursor: null } };
const as = (subject: string) => ({ subject, tokenIdentifier: `test|${subject}` });

function setup() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  return t;
}
type T = ReturnType<typeof setup>;

/** Ann's pinned, shared chat in a folder, with a document made in it. */
const seed = (t: T) =>
  t.run(async (ctx) => {
    const at = { createdAt: Date.now(), updatedAt: Date.now() };
    const folderId = await ctx.db.insert("folders", { userId: "ann", name: "Coolers", order: 0, ...at });
    const threadId = await ctx.db.insert("threads", {
      userId: "ann",
      title: "Warm cooler",
      pinnedAt: 1,
      folderId,
      shareId: "chat-link",
      ...at,
    });
    const row = { threadId, userId: "ann", updatedAt: at.updatedAt };
    await ctx.db.insert("messages", { ...row, role: "user", content: "The compressor hums", createdAt: at.createdAt });
    await ctx.db.insert("documents", {
      ...row,
      title: "Checklist",
      status: "complete",
      shortId: "doc-link",
      contentId: await ctx.db.insert("documentContents", { content: "Check the fan." }),
    });
    await ctx.db.insert("htmlArtifacts", {
      ...row,
      title: "Fan speeds",
      kind: "full",
      status: "complete",
      shortId: "page-link",
      contentId: await ctx.db.insert("htmlArtifactContents", { content: "<p>Fan</p>" }),
    });
    return { threadId, folderId };
  });
type Chat = Awaited<ReturnType<typeof seed>>;

/** Everywhere Ann, FES AI on her behalf, or someone with a link can find the chat. */
async function foundIn(t: T, { threadId, folderId }: Chat) {
  const ann = t.withIdentity(as("ann"));
  const places: Record<string, unknown> = {
    sidebar: (await ann.query(api.threads.listPage, PAGE)).page,
    "old sidebar": await ann.query(api.threads.listForCurrentUser, {}),
    pinned: await ann.query(api.threads.listPinnedForCurrentUser, {}),
    folder: (await ann.query(api.threads.listFolderPage, { folderId, ...PAGE })).page,
    "search by id": await ann.query(api.threads.getManyForCurrentUser, { threadIds: [threadId] }),
    "search by title": await ann.query(api.threads.searchTitles, { query: "cooler" }),
    "search in messages": await ann.query(api.historySearch.deepSearch, { query: "compressor" }),
    "past chats": await t.query(internal.historySearch.searchMessages, { userId: "ann", query: "compressor" }),
    "past chats by id": Object.keys(await t.query(internal.historySearch.resolveThreadTitles, { userId: "ann", threadIds: [threadId] })),
    memory: await t.query(internal.memoryIndex.listThreadIdsSince, { userId: "ann", cutoff: 0 }),
    "share link": await t.query(api.threads.getSharedThread, { shareId: "chat-link" }),
    "document link": await t.query(api.documents.getSharedDocument, { shortId: "doc-link" }),
    "its address": (await ann.query(api.threads.existsForCurrentUser, { threadId })) || null,
    "the open chat's name": await ann.query(api.threads.getForCurrentUser, { threadId }),
    "page link": await t.query(api.html.getSharedArtifact, { shortId: "page-link" }),
  };
  return Object.keys(places).filter((place) => {
    const found = places[place];
    return Array.isArray(found) ? found.length > 0 : found !== null;
  });
}

const start = (t: T, threadId: Id<"threads">, who = "ann", attempt = "a") =>
  t.withIdentity(as(who)).mutation(api.threadDeletion.start, { threadId, attempt, pressedAt: Date.now() });
const undo = (t: T, threadId: Id<"threads">, who = "ann") =>
  t.withIdentity(as(who)).mutation(api.threadDeletion.undo, { threadId, pressedAt: Date.now() });

async function pass(t: T, minutes: number) {
  vi.advanceTimersByTime(minutes * MINUTE);
  await t.finishInProgressScheduledFunctions();
}
const rows = (t: T) =>
  t.run(async (ctx) => {
    const tables = ["threads", "messages", "documents", "documentContents", "htmlArtifacts", "htmlArtifactContents"] as const;
    const counts = await Promise.all(tables.map(async (table) => (await ctx.db.query(table).collect()).length));
    return counts.reduce((sum, count) => sum + count, 0);
  });

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("FES_ACCESS_MODE", "public");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("a deleted chat", () => {
  test("is gone from every list, search and link at once, and Undo brings it back to all of them", async () => {
    const t = setup();
    const chat = await seed(t);
    const everywhere = await foundIn(t, chat);
    expect(everywhere).toHaveLength(15);

    await start(t, chat.threadId);
    expect(await foundIn(t, chat)).toEqual([]);
    await expect(t.withIdentity(as("bo")).mutation(api.threads.forkSharedThread, { shareId: "chat-link" })).rejects.toThrow("isn't available");

    await undo(t, chat.threadId);
    expect(await foundIn(t, chat)).toEqual(everywhere);
    await pass(t, 60);
    expect(await foundIn(t, chat)).toEqual(everywhere);
  });

  test("takes nothing new, so nothing someone adds goes with it, until Undo", async () => {
    const t = setup();
    const { threadId } = await seed(t);
    const ann = t.withIdentity(as("ann"));
    const [message] = (await ann.query(api.messages.listPage, { threadId, ...PAGE })).page;
    const attempts = {
      send: () => ann.mutation(api.messages.sendUserMessage, { threadId, content: "And now?" }),
      queue: () => ann.mutation(api.messageQueue.enqueue, { threadId, content: "And now?" }),
      edit: () => ann.mutation(api.messages.updateUserMessage, { threadId, messageId: message!.id, content: "It rattles" }),
      rename: () => ann.mutation(api.threads.updateThread, { threadId, title: "Cold cooler" }),
      branch: () => ann.mutation(api.threads.branchThread, { threadId, messageId: message!.id }),
    };
    await start(t, threadId);
    for (const [name, attempt] of Object.entries(attempts)) await expect(attempt(), name).rejects.toThrow("Thread not found");
    expect(await rows(t)).toBe(6);

    await undo(t, threadId);
    await attempts.edit();
    await attempts.rename();
    expect(await ann.query(api.threads.getForCurrentUser, { threadId })).toMatchObject({ title: "Cold cooler" });
  });

  test("goes for good, with everything in it, when its tab never comes back", async () => {
    const t = setup();
    const { threadId } = await seed(t);
    await start(t, threadId);
    await pass(t, 9);
    expect(await rows(t)).toBe(6);
    await pass(t, 1);
    expect(await rows(t)).toBe(0);
  });

  test("goes once when its tab does come back", async () => {
    const t = setup();
    const { threadId } = await seed(t);
    await start(t, threadId);
    await t.withIdentity(as("ann")).mutation(api.threads.deleteThread, { threadId, attempt: "a" });
    expect(await rows(t)).toBe(0);
    await pass(t, 10);
  });

  test("that another tab brought back stays, whatever its own tab still sends", async () => {
    const t = setup();
    const { threadId } = await seed(t);
    const ann = t.withIdentity(as("ann"));
    await start(t, threadId, "ann", "a");
    await start(t, threadId, "ann", "b");
    await undo(t, threadId);
    for (const attempt of ["a", "b", undefined]) await ann.mutation(api.threads.deleteThread, { threadId, attempt }).catch(() => {});
    await pass(t, 11);
    expect(await ann.query(api.threads.existsForCurrentUser, { threadId })).toBe(true);
    expect(await rows(t)).toBe(6);
  });

  test("goes for good when two tabs deleted it and the later one is closed", async () => {
    const t = setup();
    const { threadId } = await seed(t);
    await start(t, threadId, "ann", "a");
    await start(t, threadId, "ann", "b");
    expect(await t.withIdentity(as("ann")).mutation(api.threads.deleteThread, { threadId, attempt: "a" })).toBe(false);
    expect(await rows(t)).toBe(6);
    await pass(t, 11);
    expect(await rows(t)).toBe(0);
  });

  test("that was brought back and deleted again gets its full time", async () => {
    const t = setup();
    const { threadId } = await seed(t);
    await start(t, threadId);
    await pass(t, 5);
    await undo(t, threadId);
    await start(t, threadId, "ann", "again");
    await pass(t, 5);
    expect(await rows(t)).toBe(6);
    await pass(t, 5);
    expect(await rows(t)).toBe(0);
  });
});

test("only its owner can delete a chat or bring it back", async () => {
  const t = setup();
  const chat = await seed(t);
  await expect(start(t, chat.threadId, "bo")).rejects.toThrow("no longer exists");
  await start(t, chat.threadId);
  await expect(undo(t, chat.threadId, "bo")).rejects.toThrow("no longer exists");
  expect(await foundIn(t, chat)).toEqual([]);
});
