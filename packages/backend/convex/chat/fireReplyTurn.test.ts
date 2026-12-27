/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import type { FunctionArgs } from "convex/server";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { encryptSecret } from "../inference/crypto";
import { fireReply } from "../inference/fireGuard";
import schema from "../schema";

/* Someone who types "there's smoke coming from behind the reach-in" gets our own
   words from every kind of chat, and the model is never asked. That holds with
   no key and with no free messages left, where any other message is refused. */

const modules = import.meta.glob("/convex/**/*.ts");
const BOB = { subject: "bob", issuer: "https://test.fes.ai", tokenIdentifier: "https://test.fes.ai|bob" };
const REPORT = "there's smoke coming from behind the reach-in";
const OUR_WORDS = fireReply(REPORT)!;
const MODEL_WORDS = "Shut off power at the breaker first.";
// Fake, split so the secret scan doesn't read it as a real key.
const DEPLOYMENT_KEY = "sk-or-" + "test-deployment";

/** A model that always sends people to the breaker. Returns the chat requests it got. */
function fakeOpenRouter() {
  const requests: string[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const { stream } = JSON.parse(String(init?.body ?? "{}")) as { stream?: boolean };
    if (!stream) return new Response("not expected", { status: 400 });
    requests.push(String(input));
    const chunk = (delta: object, finish_reason: string | null) =>
      "data: " + JSON.stringify({ id: "gen-1", object: "chat.completion.chunk", created: 1, model: "test/model", choices: [{ index: 0, delta, finish_reason }] }) + "\n\n";
    return new Response(chunk({ role: "assistant", content: MODEL_WORDS }, null) + chunk({}, "stop") + "data: [DONE]\n\n", {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    });
  });
  return requests;
}

function setup() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  return t;
}
type T = ReturnType<typeof setup>;

async function send(t: T, message: FunctionArgs<typeof api.messages.sendUserMessage>) {
  const { assistantId } = await t.withIdentity(BOB).mutation(api.messages.sendUserMessage, message);
  await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(1));
  const reply = await t.run((ctx) => ctx.db.get(assistantId));
  return { status: reply?.status, content: reply?.content };
}

// Load the turn's module graph once, before the fake clock starts.
beforeAll(async () => {
  await Promise.all(["/convex/messages.ts", "/convex/inference.ts"].map((path) => modules[path]!()));
}, 120_000);

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("OPENROUTER_API_KEY", DEPLOYMENT_KEY);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

test.each([
  ["an ordinary chat", {}],
  ["an agent", { agentId: "starter:equipment-help" }],
  ["an incognito chat", { incognito: true }],
])("%s: a report of smoke gets our words, and no model is asked", async (_name, chat) => {
  const requests = fakeOpenRouter();
  const t = setup();

  expect(await send(t, { content: REPORT, ...chat })).toEqual({ status: "complete", content: OUR_WORDS });
  expect(requests).toEqual([]);

  // The same chat asks the model about anything else.
  expect(await send(t, { content: "why is the walk-in warm", ...chat })).toEqual({ status: "complete", content: MODEL_WORDS });
  expect(requests).toHaveLength(1);
});

test("Try again gets our words again, and a reply stopped before it starts stays stopped", async () => {
  const requests = fakeOpenRouter();
  const t = setup();
  const bob = t.withIdentity(BOB);
  const settle = async (assistantId: Id<"messages">) => {
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(1));
    return await t.run((ctx) => ctx.db.get(assistantId));
  };

  const first = await bob.mutation(api.messages.sendUserMessage, { content: REPORT });
  await settle(first.assistantId);
  await bob.mutation(api.messages.resetAssistantMessage, { threadId: first.threadId, messageId: first.assistantId });
  expect(await settle(first.assistantId)).toMatchObject({ status: "complete", content: OUR_WORDS });

  const { threadId, assistantId: messageId, streamId } = await bob.mutation(api.messages.sendUserMessage, { content: REPORT });
  await bob.mutation(api.messages.updateAssistantMessage, { threadId, messageId, streamId, content: "", status: "stopped" });
  expect(await settle(messageId)).toMatchObject({ status: "stopped", content: "" });
  expect(requests).toEqual([]);
});

test("with no model key: our words, not a request to add one", async () => {
  vi.stubEnv("OPENROUTER_API_KEY", "");
  const requests = fakeOpenRouter();
  const t = setup();

  expect(await send(t, { content: REPORT })).toEqual({ status: "complete", content: OUR_WORDS });
  expect((await send(t, { content: "why is the walk-in warm" })).status).toBe("error");
  expect(requests).toEqual([]);
});

test("with a model from the catalog picked and no key: our words, unless that model makes pictures", async () => {
  vi.stubEnv("OPENROUTER_API_KEY", "");
  const requests = fakeOpenRouter();
  const t = setup();
  const ask = async (slug: string, imageOutput: boolean) => {
    const capabilities = { vision: true, files: false, audio: false, reasoning: false, tools: true, imageOutput, contextLength: 100_000 };
    await t.run((ctx) =>
      ctx.db.insert("models", { slug, displayName: slug, company: "Test", modelName: slug, capabilities, enabled: true, createdAt: 0, updatedAt: 0 }),
    );
    return await send(t, { content: REPORT, options: { model: slug, thinking: false, search: false } });
  };

  expect(await ask("test/writer", false)).toEqual({ status: "complete", content: OUR_WORDS });
  expect((await ask("test/painter", true)).status).toBe("error");
  expect(requests).toEqual([]);
});

test("with today's free messages used up: our words, and the count stays as it was", async () => {
  vi.stubEnv("FES_ACCESS_MODE", "public");
  vi.stubEnv("FES_FREE_DAILY_LIMIT", "1");
  fakeOpenRouter();
  const t = setup();
  const used = () =>
    t.run(async (ctx) => (await ctx.db.query("freeUsageDaily").collect()).find((row) => row.counter === "user:bob")?.count);

  expect((await send(t, { content: "why is the walk-in warm" })).status).toBe("complete");
  expect((await send(t, { content: "and the ice machine?" })).status).toBe("error");
  expect(await send(t, { content: REPORT })).toEqual({ status: "complete", content: OUR_WORDS });
  expect(await used()).toBe(1);
});

test("with the Image model picked: a picture is painted, but a free message goes to the chat model and gets our words", async () => {
  const pictures: string[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    if (String(input).endsWith("/images")) pictures.push(String(input));
    return new Response("not today", { status: 400 });
  });
  const message = { content: "the kitchen is on fire", options: { model: "Image", thinking: false, search: false } };
  const t = setup();
  expect((await send(t, message)).content).toBe(fireReply(message.content));
  expect(pictures).toEqual([]);

  // Their own key, so the model they picked is the one that runs.
  vi.stubEnv("MODEL_KEY_ENCRYPTION_KEY", btoa("k".repeat(32)));
  const keyCipher = await encryptSecret("sk-or-" + "own-key", "modelKeys");
  await t.run((ctx) =>
    ctx.db.insert("userModelKeys", { userId: "bob", provider: "openrouter", keyCipher, last4: "-key", status: "valid", createdAt: Date.now() }),
  );
  expect((await send(t, message)).content).not.toContain("Get everyone out");
  expect(pictures).toHaveLength(1);
});

test("a locked chat: our words reach the tab as a finished reply, with no key and no model", async () => {
  vi.useRealTimers();
  vi.stubEnv("OPENROUTER_API_KEY", "");
  const requests = fakeOpenRouter();
  const t = setup();
  const ids = await t.run(async (ctx) => {
    const now = Date.now();
    const threadId = await ctx.db.insert("threads", {
      userId: "bob",
      title: "Locked chat",
      titleStatus: "ready",
      createdAt: now,
      updatedAt: now,
      lock: { version: 1, salt: "c2FsdA", iterations: 1, passwordWrapped: "aXY.d3JhcA", recoveryWrapped: "aXY.d3JhcA" },
    });
    const assistantId = await ctx.db.insert("messages", {
      threadId,
      userId: "bob",
      role: "assistant",
      content: "",
      createdAt: now,
      updatedAt: now,
      status: "streaming",
      phases: [],
      model: "Fast",
      thinking: false,
      search: false,
      heartbeatAt: now,
      lockedAttemptId: "attempt-1",
    });
    return { threadId, assistantId };
  });
  const ask = async (content: string) => {
    const response = await t.withIdentity(BOB).fetch("/locked-stream", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...ids, attemptId: "attempt-1", model: "Fast", thinking: false, messages: [{ role: "user", content }] }),
    });
    const events = (await response.text()).split("\n").filter(Boolean).map((line) => JSON.parse(line) as object);
    return { status: response.status, events };
  };

  expect(await ask(REPORT)).toEqual({
    status: 200,
    events: [{ t: "delta", v: OUR_WORDS }, { t: "done", outputTokens: 0, durationMs: 0 }],
  });
  expect((await ask("why is the walk-in warm")).status).toBe(412);
  expect(requests).toEqual([]);
}, 60_000);
