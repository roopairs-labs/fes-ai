/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { LOCKED_THREAD_TITLE } from "../lockedThreads";
import schema from "../schema";

/* A locked chat's name is sealed, like its messages. The server calls it
   "Locked chat", and only a tab holding the key shows the real name. */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const BOB = { subject: "bob", issuer: ISSUER, tokenIdentifier: `${ISSUER}|bob` };
const CHAT_COMPLETIONS = "https://openrouter.ai/api/v1/chat/completions";
const NAME = "Walk-in cooler";
const NEW_NAME = "Warm walk-in cooler";

const SEALED = "wlk1.aXY.c2VhbGVk";
const LOCK = {
  version: 1,
  salt: "c2FsdA",
  iterations: 1,
  passwordWrapped: "aXY.d3JhcA",
  recoveryWrapped: "aXY.d3JhcA",
};

// Waits use real time, and a busy CI machine can take seconds to load the backend.
vi.setConfig({ testTimeout: 30_000 });
const eventually = (check: () => unknown) => vi.waitFor(check, { timeout: 10_000 });

function setup() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  return t;
}
type T = ReturnType<typeof setup>;
type Chat = { threadId: Id<"threads"> };

/** Bob's chat: one question and its answer. */
const seedChat = (t: T): Promise<Chat> =>
  t.run(async (ctx) => {
    const times = { createdAt: Date.now(), updatedAt: Date.now() };
    const threadId = await ctx.db.insert("threads", { userId: "bob", title: NAME, titleStatus: "ready", ...times });
    const row = { threadId, userId: "bob", ...times };
    await ctx.db.insert("messages", { ...row, role: "user", content: "Why is the walk-in warm?" });
    await ctx.db.insert("messages", {
      ...row,
      role: "assistant",
      content: "Check the door seal.",
      status: "complete",
      phases: [],
      model: "Fast",
    });
    return { threadId };
  });

const threadRow = (t: T, { threadId }: Chat) => t.run((ctx) => ctx.db.get(threadId));

/** Locks the chat the way its owner's tab does. */
async function lock(t: T, { threadId }: Chat) {
  const rows = await t.run((ctx) =>
    ctx.db
      .query("messages")
      .withIndex("by_thread_created_at", (q) => q.eq("threadId", threadId))
      .collect(),
  );
  await t.withIdentity(BOB).mutation(api.lockedThreads.lockThread, {
    threadId,
    lock: LOCK,
    lockedTitle: SEALED,
    bodies: rows.map((row) => ({ messageId: row._id, content: SEALED, updatedAt: row.updatedAt })),
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("FES_ACCESS_MODE", "public");
  // Fake, split so the secret scan doesn't read it as a real key.
  vi.stubEnv("OPENROUTER_API_KEY", "sk-or-" + "test-deployment");
  for (const method of ["warn", "log"] as const) vi.spyOn(console, method).mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("saving a title", () => {
  type Step = [name: string, run: (t: T, chat: Chat) => Promise<unknown>];

  const SAVES: Step[] = [
    ["setThreadTitle", (t, chat) => t.mutation(internal.inference.setThreadTitle, { ...chat, title: NEW_NAME })],
    [
      "finishTitleRegeneration",
      (t, chat) => t.mutation(internal.inference.finishTitleRegeneration, { ...chat, title: NEW_NAME }),
    ],
  ];

  test.each(SAVES)("%s names an open chat", async (_name, save) => {
    const t = setup();
    const chat = await seedChat(t);
    await t.run((ctx) => ctx.db.patch(chat.threadId, { titleStatus: "generating" }));
    await save(t, chat);
    expect(await threadRow(t, chat)).toMatchObject({ title: NEW_NAME, titleStatus: "ready" });
  });

  test.each(SAVES)("%s leaves a locked chat as it is", async (_name, save) => {
    const t = setup();
    const chat = await seedChat(t);
    await lock(t, chat);
    const locked = await threadRow(t, chat);
    await save(t, chat);
    expect(await threadRow(t, chat)).toEqual(locked);
  });

  const JOBS: Step[] = [
    [
      "the first title",
      (t, { threadId }) =>
        t.run((ctx) =>
          ctx.scheduler.runAfter(0, internal.inference.generateThreadTitle, { threadId, prompt: "Warm walk-in" }),
        ),
    ],
    ["a new title", (t, { threadId }) => t.withIdentity(BOB).mutation(api.threads.regenerateTitle, { threadId })],
  ];

  test.each(JOBS)("%s that arrives after the chat was locked is dropped", async (_name, start) => {
    const t = setup();
    const chat = await seedChat(t);
    let answer!: () => void;
    const answered = new Promise<void>((resolve) => (answer = resolve));
    const fetch = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) !== CHAT_COMPLETIONS) return new Response("not expected", { status: 400 });
      await answered;
      return Response.json({
        id: "gen-1",
        object: "chat.completion",
        created: 1,
        model: "test/model",
        choices: [{ index: 0, message: { role: "assistant", content: NEW_NAME }, finish_reason: "stop" }],
        usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13, cost: 0 },
      });
    });
    vi.stubGlobal("fetch", fetch);

    await start(t, chat);
    await vi.advanceTimersByTimeAsync(0);
    await eventually(() => expect(fetch).toHaveBeenCalledTimes(1));
    await lock(t, chat);
    const locked = await threadRow(t, chat);
    expect(locked).toMatchObject({ title: LOCKED_THREAD_TITLE, titleStatus: "ready", lockedTitle: SEALED });

    answer();
    await eventually(async () => {
      const jobs = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
      expect(jobs.find(({ name }) => /ThreadTitle$/.test(name))?.state.kind).toBe("success");
    });
    expect(await threadRow(t, chat)).toEqual(locked);
  });
});

test("every list calls a locked chat by its placeholder", async () => {
  const t = setup();
  const bob = t.withIdentity(BOB);
  const open = await seedChat(t);
  const { threadId } = await seedChat(t);
  const folderId = await t.run(async (ctx) => {
    const folderId = await ctx.db.insert("folders", { userId: "bob", name: "Coolers", order: 0, createdAt: 1, updatedAt: 1 });
    for (const id of [open.threadId, threadId]) await ctx.db.patch(id, { folderId, pinnedAt: 1 });
    await ctx.db.patch(threadId, { lock: LOCK, lockedTitle: SEALED });
    return folderId;
  });

  const paginationOpts = { numItems: 10, cursor: null };
  const lists = [
    (await bob.query(api.threads.listPage, { paginationOpts })).page,
    (await bob.query(api.threads.listFolderPage, { folderId, paginationOpts })).page,
    await bob.query(api.threads.listPinnedForCurrentUser, {}),
    await bob.query(api.threads.listForCurrentUser, {}),
    await bob.query(api.threads.getManyForCurrentUser, { threadIds: [open.threadId, threadId] }),
    [
      await bob.query(api.threads.getForCurrentUser, { threadId: open.threadId }),
      await bob.query(api.threads.getForCurrentUser, { threadId }),
    ],
  ];
  for (const list of lists) {
    expect(list).toHaveLength(2);
    expect(list).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: open.threadId, title: NAME, locked: false }),
        expect.objectContaining({ id: threadId, title: LOCKED_THREAD_TITLE, locked: true, lockedTitle: SEALED }),
      ]),
    );
  }

  const threadIds = [open.threadId, threadId];
  expect(await t.query(internal.userMemory.threadTitlesForSources, { userId: "bob", threadIds })).toEqual({
    [open.threadId]: NAME,
    [threadId]: LOCKED_THREAD_TITLE,
  });
});

describe("naming a chat that starts out locked", () => {
  const OTHER = "wlk1.aXY.b3RoZXI";

  const start = (t: T) => t.withIdentity(BOB).mutation(api.lockedThreads.createLockedThread, { lock: LOCK });
  const send = (t: T, { threadId }: Chat, lockedTitle: string) =>
    t.withIdentity(BOB).mutation(api.lockedThreads.sendLockedMessage, {
      threadId,
      content: SEALED,
      model: "Fast",
      thinking: false,
      lockedTitle,
    });

  test("the first message names it, and only for whoever holds the key", async () => {
    const t = setup();
    const chat = await start(t);
    await send(t, chat, SEALED);
    expect(await threadRow(t, chat)).toMatchObject({ title: LOCKED_THREAD_TITLE, lockedTitle: SEALED });
  });

  test("a name given before the first message stays", async () => {
    const t = setup();
    const chat = await start(t);
    await t.withIdentity(BOB).mutation(api.lockedThreads.setLockedTitle, { ...chat, lockedTitle: OTHER });
    await send(t, chat, SEALED);
    expect(await threadRow(t, chat)).toMatchObject({ title: LOCKED_THREAD_TITLE, lockedTitle: OTHER });
  });
});
