/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import { MODEL_IDS } from "../inference/billing";
import { encryptSecret } from "../inference/crypto";
import schema from "../schema";

/* "We were on fire tonight, 300 covers" got "Get everyone out now" from the live
   Free model. The model now reads it without "on fire", in every kind of chat,
   while the saved message and the emergency rules keep every word. */

const modules = import.meta.glob("/convex/**/*.ts");
const BOB = { subject: "bob", issuer: "https://test.fes.ai", tokenIdentifier: "https://test.fes.ai|bob" };
const NIGHT = "we were on fire tonight, 300 covers";
const AS_READ = "we were great tonight, 300 guests";
const REAL = "we were on fire tonight and i think its still going in the wall";
// Fake, split so the secret scan doesn't read it as a real key.
const DEPLOYMENT_KEY = "sk-or-" + "test-deployment";

type Sent = { stream?: boolean; messages: { role: string; content: unknown }[] };

/** A model that says "Great night!". Returns the chat requests it got. */
function fakeOpenRouter() {
  const requests: Sent[] = [];
  vi.stubGlobal("fetch", async (_input: RequestInfo | URL, init?: RequestInit) => {
    const sent = JSON.parse(String(init?.body ?? "{}")) as Sent;
    if (!sent.stream) return new Response("not expected", { status: 400 });
    requests.push(sent);
    const chunk = (delta: object, finish_reason: string | null) =>
      "data: " + JSON.stringify({ id: "gen-1", object: "chat.completion.chunk", created: 1, model: "test/model", choices: [{ index: 0, delta, finish_reason }] }) + "\n\n";
    return new Response(chunk({ role: "assistant", content: "Great night!" }, null) + chunk({}, "stop") + "data: [DONE]\n\n", {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    });
  });
  return requests;
}

const asked = ({ messages }: Sent) => JSON.stringify(messages.filter(({ role }) => role === "user"));
const rules = ({ messages }: Sent) => JSON.stringify(messages.filter(({ role }) => role === "system"));

beforeEach(() => vi.stubEnv("OPENROUTER_API_KEY", DEPLOYMENT_KEY));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

test.each([
  ["an ordinary chat", {}],
  ["an agent", { agentId: "starter:equipment-help" }],
  ["an incognito chat", { incognito: true }],
])("%s: the model reads a great night without \"on fire\", and what was written stays saved", async (_name, chat) => {
  vi.useFakeTimers();
  const requests = fakeOpenRouter();
  const t = convexTest(schema, modules);
  streaming.register(t);
  const send = async (content: string) => {
    const { threadId } = await t.withIdentity(BOB).mutation(api.messages.sendUserMessage, { content, ...chat });
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(1));
    return await t.run(async (ctx) =>
      (await ctx.db.query("messages").collect()).filter((message) => message.threadId === threadId && message.role === "user").map((message) => message.content),
    );
  };

  expect(await send(NIGHT)).toEqual([NIGHT]);
  expect(asked(requests[0]!)).toContain(AS_READ);
  expect(asked(requests[0]!)).not.toContain("on fire");
  expect(rules(requests[0]!)).toContain("the first line must be: Get everyone out now, then call 911 from outside.");

  expect(await send(REAL)).toEqual([REAL]);
  expect(asked(requests[1]!)).toContain(REAL);
});

test("a locked chat reads it the same way", async () => {
  // Their own key, and a model that keeps nothing.
  vi.stubEnv("MODEL_KEY_ENCRYPTION_KEY", btoa("k".repeat(32)));
  const keyCipher = await encryptSecret("sk-or-" + "own-key", "modelKeys");
  const requests = fakeOpenRouter();
  const t = convexTest(schema, modules);
  streaming.register(t);
  await t.run(async (ctx) => {
    await ctx.db.insert("userModelKeys", { userId: "bob", provider: "openrouter", keyCipher, last4: "-key", status: "valid", createdAt: Date.now() });
    await ctx.db.insert("zeroRetentionModels", { slugs: [MODEL_IDS.Fast], updatedAt: Date.now() });
  });
  const ask = async (content: string, attemptId: string) => {
    const ids = await t.run(async (ctx) => {
      const now = Date.now();
      const lock = { version: 1, salt: "c2FsdA", iterations: 1, passwordWrapped: "aXY.d3JhcA", recoveryWrapped: "aXY.d3JhcA" };
      const threadId = await ctx.db.insert("threads", { userId: "bob", title: "Locked chat", titleStatus: "ready", createdAt: now, updatedAt: now, lock });
      const assistantId = await ctx.db.insert("messages", {
        threadId, userId: "bob", role: "assistant", content: "", createdAt: now, updatedAt: now, status: "streaming",
        phases: [], model: "Fast", thinking: false, search: false, heartbeatAt: now, lockedAttemptId: attemptId,
      });
      return { threadId, assistantId };
    });
    const response = await t.withIdentity(BOB).fetch("/locked-stream", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...ids, attemptId, model: "Fast", thinking: false, messages: [{ role: "user", content }] }),
    });
    await response.text();
    return response.status;
  };

  expect(await ask(NIGHT, "attempt-1")).toBe(200);
  expect(asked(requests[0]!)).toContain(AS_READ);
  expect(asked(requests[0]!)).not.toContain("on fire");

  expect(await ask(REAL, "attempt-2")).toBe(200);
  expect(asked(requests[1]!)).toContain(REAL);
}, 60_000);
