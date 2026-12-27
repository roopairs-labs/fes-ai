/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { MAX_DOCUMENT_BYTES } from "../messageLimits";
import { failedQueuedUserRow, SHORTENED_NOTE } from "../messageQueue";
import schema from "../schema";

/* messages.typed: the person wrote this in the message box. The sending tab
   says so, and it stays with the message wherever the message goes. */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const as = (subject: string) => ({ subject, issuer: ISSUER, tokenIdentifier: `${ISSUER}|${subject}` });
const LOCK = { version: 1, salt: "c2FsdA", iterations: 1, passwordWrapped: "aXY.d3JhcA", recoveryWrapped: "aXY.d3JhcA" };

function setup() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  return t;
}
type T = ReturnType<typeof setup>;
type ThreadId = Id<"threads">;

/* The replies aren't under test, and would run after the test is over. */
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout"] });
  vi.stubEnv("FES_ACCESS_MODE", "public");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

const rowsOf = (t: T, threadId: ThreadId) =>
  t.run((ctx) =>
    ctx.db
      .query("messages")
      .withIndex("by_thread_created_at", (q) => q.eq("threadId", threadId))
      .collect(),
  );
const marks = async (t: T, threadId: ThreadId) =>
  (await rowsOf(t, threadId)).filter(({ role }) => role === "user").map(({ content, typed }) => [content, typed]);

const send = async (t: T, content: string, extra: { threadId?: ThreadId; typed?: boolean } = {}) =>
  (await t.withIdentity(as("ann")).mutation(api.messages.sendUserMessage, { content, ...extra })) as {
    threadId: ThreadId;
    userMessageId: Id<"messages">;
    assistantId: Id<"messages">;
  };
const stop = (t: T, threadId: ThreadId, messageId: Id<"messages">) =>
  t.withIdentity(as("ann")).mutation(api.messages.updateAssistantMessage, { threadId, messageId, status: "stopped" });

/** A chat with one typed message and the answer to a form, and no reply running. */
async function chat(t: T) {
  const { threadId, assistantId } = await send(t, "Our fryer is a Vulcan", { typed: true });
  await stop(t, threadId, assistantId);
  const next = await send(t, "Which part?: the thermostat", { threadId, typed: false });
  await stop(t, threadId, next.assistantId);
  return threadId;
}
const MARKS = [
  ["Our fryer is a Vulcan", true],
  ["Which part?: the thermostat", false],
];

describe("the typed mark", () => {
  test("is saved as the tab sends it, and left out when it sends none", async () => {
    const t = setup();
    expect(await marks(t, await chat(t))).toEqual(MARKS);
    const { threadId } = await send(t, "from an older tab");
    expect(await marks(t, threadId)).toEqual([["from an older tab", undefined]]);
  });

  test("waits in the queue with its message", async () => {
    const t = setup();
    const { threadId, assistantId } = await send(t, "hello", { typed: true });
    const queue = (content: string, typed?: boolean) =>
      t.withIdentity(as("ann")).mutation(api.messageQueue.enqueue, { threadId, content, ...(typed ? { typed } : {}) });
    await queue("then a gasket", true);
    await queue("then a hose");
    await stop(t, threadId, assistantId);
    await stop(t, threadId, (await rowsOf(t, threadId)).at(-1)!._id);
    expect(await marks(t, threadId)).toEqual([
      ["hello", true],
      ["then a gasket", true],
      ["then a hose", undefined],
    ]);
  });

  test("stays on a queued message that couldn't be sent", async () => {
    const t = setup();
    const { threadId, assistantId } = await send(t, "hello", { typed: true });
    const storageId = await t.run(async (ctx) => {
      const id = await ctx.storage.store(new Blob(["png"], { type: "image/png" }));
      await ctx.db.insert("uploads", { storageId: id, userId: "ann", claimedAt: Date.now() });
      return id;
    });
    await t.withIdentity(as("ann")).mutation(api.messageQueue.enqueue, {
      threadId,
      content: "and this photo",
      attachments: [{ id: "a1", name: "part.png", size: 3, type: "image/png", storageId }],
      typed: true,
    });
    await t.run((ctx) => ctx.storage.delete(storageId));
    await stop(t, threadId, assistantId);
    expect((await rowsOf(t, threadId)).at(-1)?.status).toBe("error");
    expect((await marks(t, threadId)).at(-1)).toEqual(["and this photo", true]);
  });

  test("comes off a queued message that had to be cut short", () => {
    const failed = (content: string) =>
      failedQueuedUserRow(
        { threadId: "chat" as ThreadId, userId: "ann", content, typed: true },
        { attachments: [], reply: "Too long to send." },
        1,
      );
    expect(failed("a gasket")).toHaveProperty("typed", true);
    const cut = failed("a".repeat(MAX_DOCUMENT_BYTES));
    expect(cut.content.endsWith(SHORTENED_NOTE)).toBe(true);
    expect(cut).not.toHaveProperty("typed");
  });

  test("goes into a branch, and never into someone else's copy", async () => {
    const t = setup();
    const threadId = await chat(t);
    const messageId = (await rowsOf(t, threadId)).at(-2)!._id;
    const branch = await t.withIdentity(as("ann")).mutation(api.threads.branchThread, { threadId, messageId });
    expect(await marks(t, branch.threadId as ThreadId)).toEqual(MARKS);

    const { shareId } = await t.withIdentity(as("ann")).mutation(api.threads.shareThread, { threadId });
    const copy = await t.withIdentity(as("gus")).mutation(api.threads.forkSharedThread, { shareId });
    expect((await marks(t, copy.threadId as ThreadId)).map(([, typed]) => typed)).toEqual([undefined, undefined]);
  });

  test("stays through an edit, a lock and an unlock", async () => {
    const t = setup();
    const ann = t.withIdentity(as("ann"));
    const threadId = await chat(t);
    const [first] = await rowsOf(t, threadId);
    await ann.mutation(api.messages.updateUserMessage, { threadId, messageId: first._id, content: "Our fryer is a Pitco" });
    const texts = (await rowsOf(t, threadId)).map(({ content }) => content);
    const bodies = async (textOf: (index: number) => string) =>
      (await rowsOf(t, threadId)).map(({ _id, updatedAt }, index) => ({ messageId: _id, updatedAt, content: textOf(index) }));
    await ann.mutation(api.lockedThreads.lockThread, {
      threadId,
      lock: LOCK,
      lockedTitle: "wlk1.aXY.c2VhbGVk",
      bodies: await bodies(() => "wlk1.aXY.c2VhbGVk"),
    });
    await ann.mutation(api.lockedThreads.removeLock, { threadId, title: "Fryer", bodies: await bodies((index) => texts[index]) });
    expect(await marks(t, threadId)).toEqual([["Our fryer is a Pitco", true], MARKS[1]]);
  });
});
