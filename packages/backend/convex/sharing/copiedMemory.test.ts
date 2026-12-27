/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import schema from "../schema";

/* "Read past chats" in Settings saves a person's chats to their memory. In a
   chat they continued from someone else's, only their own part is about them. */

const modules = import.meta.glob("/convex/**/*.ts");
const as = (subject: string) => ({
  subject,
  issuer: "https://test.fes.ai",
  tokenIdentifier: `https://test.fes.ai|${subject}`,
});

function setup() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  return t;
}
type T = ReturnType<typeof setup>;

type Turn = Pick<Doc<"messages">, "role" | "content" | "attachments">;
const PHOTO: Turn = {
  role: "user",
  content: "",
  attachments: [{ id: "a", name: "nameplate.png", size: 1, type: "image/png" }],
};
const SHARED: Turn[] = [
  { role: "user", content: "Why is our walk-in cooler warm?" },
  { role: "assistant", content: "A dirty condenser coil is the usual cause." },
];
const OWN: Turn[] = [
  { role: "user", content: "Which part do I clean first?" },
  { role: "assistant", content: "Start with the coil fins." },
];

async function write(t: T, threadId: Id<"threads">, userId: string, turns: Turn[]) {
  await t.run(async (ctx) => {
    for (const [index, turn] of turns.entries()) {
      const at = Date.now() + index + 1;
      await ctx.db.insert("messages", {
        threadId,
        userId,
        ...turn,
        ...(turn.role === "assistant" ? { status: "complete" as const } : {}),
        createdAt: at,
        updatedAt: at,
      });
    }
  });
}

/** Gus shares a chat, and ann continues it. */
async function continuedChat(t: T, shared = SHARED) {
  const threadId = await t.run((ctx) =>
    ctx.db.insert("threads", { userId: "gus", title: "Warm cooler", createdAt: 1, updatedAt: 1 }),
  );
  await write(t, threadId, "gus", shared);
  const { shareId } = await t.withIdentity(as("gus")).mutation(api.threads.shareThread, { threadId });
  const copy = await t.withIdentity(as("ann")).mutation(api.threads.forkSharedThread, { shareId });
  vi.advanceTimersByTime(1_000);
  return copy.threadId as Id<"threads">;
}

/** Ann asks for the last reply again and gets a new one. */
async function askAgain(t: T, threadId: Id<"threads">, content: string) {
  const reply = await t.run((ctx) =>
    ctx.db
      .query("messages")
      .withIndex("by_thread_created_at", (q) => q.eq("threadId", threadId))
      .order("desc")
      .first(),
  );
  await t
    .withIdentity(as("ann"))
    .mutation(api.messages.resetAssistantMessage, { threadId, messageId: reply!._id });
  await t.run((ctx) => ctx.db.patch(reply!._id, { content, status: "complete" }));
}

/** Runs ann's sync. Returns what it saved. */
async function sync(t: T) {
  const saved: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (new URL(url).pathname === "/v3/documents") saved.push(JSON.parse(String(init?.body)).content);
    return Response.json({ id: "doc", status: "queued" });
  });
  const { runId } = await t.mutation(internal.memoryIndex.beginRun, { userId: "ann" });
  await t.action(internal.memoryIndex.processRun, { runId: runId! });
  expect((await t.run((ctx) => ctx.db.get(runId!)))?.status).toBe("complete");
  return saved;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.stubEnv("FES_ACCESS_MODE", "public");
  vi.stubEnv("SUPERMEMORY_API_KEY", "sm-" + "test-key");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

test("a continued chat is saved without the other person's part", async () => {
  const t = setup();
  await write(t, await continuedChat(t), "ann", OWN);

  expect(await sync(t)).toEqual([
    "FES AI chat transcript\n\nUser: Which part do I clean first?\n\nAssistant: Start with the coil fins.",
  ]);
});

test("one the person hasn't written in isn't saved", async () => {
  const t = setup();
  await continuedChat(t);

  expect(await sync(t)).toEqual([]);
});

test("nor is a new answer to the other person's question", async () => {
  const t = setup();
  await askAgain(t, await continuedChat(t), "Check the door gasket.");
  await askAgain(t, await continuedChat(t, [PHOTO, SHARED[1]!]), "That is a Model 5.");

  expect(await sync(t)).toEqual([]);
});

test("nor is one in an older copy, where a question that was only a photo is missing", async () => {
  const t = setup();
  const threadId = await continuedChat(t, [PHOTO, SHARED[1]!]);
  await t.run(async (ctx) => {
    const photo = await ctx.db
      .query("messages")
      .withIndex("by_thread_created_at", (q) => q.eq("threadId", threadId))
      .first();
    await ctx.db.delete(photo!._id);
  });
  await askAgain(t, threadId, "That is a Model 5.");

  expect(await sync(t)).toEqual([]);
});

test("an answer to the person's own photo is saved", async () => {
  const t = setup();
  await write(t, await continuedChat(t), "ann", [PHOTO, { role: "assistant", content: "That is a Model 5." }]);

  expect(await sync(t)).toEqual(["FES AI chat transcript\n\nAssistant: That is a Model 5."]);
});

test("a new title is still made from the whole chat", async () => {
  const t = setup();
  const threadId = await continuedChat(t);
  await write(t, threadId, "ann", OWN);

  const transcript = await t.query(internal.memoryIndex.getThreadTranscript, { threadId, userId: "ann" });

  expect(transcript.map(({ content }) => content)).toEqual([...SHARED, ...OWN].map(({ content }) => content));
});
