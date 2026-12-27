/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type { Id } from "../_generated/dataModel";
import schema from "../schema";

/* /locked-stream writes the reply that is waiting in a locked chat, and only
   that one. Anything else is refused before a model is asked. */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const ANN = { subject: "ann", issuer: ISSUER, tokenIdentifier: `${ISSUER}|ann` };
const LOCK = {
  version: 1,
  salt: "c2FsdA",
  iterations: 1,
  passwordWrapped: "aXY.d3JhcA",
  recoveryWrapped: "aXY.d3JhcA",
};

const setup = () => convexTest(schema, modules);
type T = ReturnType<typeof setup>;

let asked: string[];
beforeEach(() => {
  asked = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    asked.push(String(input));
    return new Response("not in this test", { status: 500 });
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

/** One of Ann's chats, with a reply waiting to be written. */
async function addChat(t: T, locked: boolean) {
  return await t.run(async (ctx) => {
    const threadId = await ctx.db.insert("threads", {
      userId: "ann",
      title: "Walk-in cooler",
      createdAt: 1,
      updatedAt: 1,
      ...(locked ? { lock: LOCK } : {}),
    });
    const assistantId = await ctx.db.insert("messages", {
      threadId,
      userId: "ann",
      role: "assistant",
      content: "",
      status: "streaming",
      phases: [],
      lockedAttemptId: "attempt-1",
      createdAt: 1,
      updatedAt: 1,
    });
    return { threadId, assistantId };
  });
}

async function askFor(t: T, threadId: Id<"threads">, assistantId: Id<"messages">) {
  const response = await t.withIdentity(ANN).fetch("/locked-stream", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      threadId,
      assistantId,
      attemptId: "attempt-1",
      model: "Fast",
      thinking: false,
      messages: [{ role: "user", content: "Why is it warm?" }],
    }),
  });
  return { status: response.status, event: JSON.parse(await response.text()) as unknown };
}

test("a chat that isn't locked gets no reply here", async () => {
  const t = setup();
  const { threadId, assistantId } = await addChat(t, false);
  expect(await askFor(t, threadId, assistantId)).toEqual({
    status: 403,
    event: { t: "error", message: "This chat is not locked." },
  });
  expect(asked).toEqual([]);
});

test("a reply that belongs to another chat is refused", async () => {
  const t = setup();
  const { threadId } = await addChat(t, true);
  const { assistantId } = await addChat(t, true);
  expect(await askFor(t, threadId, assistantId)).toEqual({
    status: 403,
    event: { t: "error", message: "Message not found" },
  });
  expect(asked).toEqual([]);
});
