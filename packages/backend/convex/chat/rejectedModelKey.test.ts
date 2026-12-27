/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import schema from "../schema";

/* A saved OpenRouter key that stops working while someone is chatting. The
   turn that finds out marks the key invalid and answers with the add-a-key
   prompt, so the next turn can use the shared key. Only OpenRouter refusing
   the key itself counts: no credits, a blocked request, or a 401 from a
   provider behind OpenRouter leave a working key alone. */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const BOB = { subject: "bob", issuer: ISSUER, tokenIdentifier: `${ISSUER}|bob` };
const PROVIDER = { provider: "openrouter" } as const;
const OPENROUTER = "https://openrouter.ai/api/v1";
// Fakes, split so the secret scan doesn't read them as real keys.
const BOB_KEY = "sk-or-" + "test-bob-0001";
const BOB_NEW_KEY = "sk-or-" + "test-bob-0002";
const SHARED_KEY = "sk-or-" + "test-shared";

const KEY_TURNED_DOWN = "__MODEL_KEY__:key_invalid";
const KEY_NOT_CHECKED = "__MODEL_KEY__:key_unverified";

function setup() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  return t;
}
type T = ReturnType<typeof setup>;

const refusal = (code: number, message: string, metadata?: Record<string, unknown>) =>
  Response.json({ error: { code, message, ...(metadata ? { metadata } : {}) } }, { status: code });

const chunkBase = { id: "gen-1", object: "chat.completion.chunk", created: 1, model: "test/model" };

function streamed(delta: Record<string, unknown>, finishReason: string): Response {
  const chunks = [
    { ...chunkBase, choices: [{ index: 0, delta: { role: "assistant", ...delta }, finish_reason: null }] },
    {
      ...chunkBase,
      choices: [{ index: 0, delta: {}, finish_reason: finishReason }],
      usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30, cost: 0.001 },
    },
  ];
  const body = `${chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("")}data: [DONE]\n\n`;
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}
const reply = (content: string) => streamed({ content }, "stop");
const toolCall = (name: string, input: unknown) =>
  streamed(
    { tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name, arguments: JSON.stringify(input) } }] },
    "tool_calls",
  );

/**
 * OpenRouter as a turn sees it: every endpoint refuses a revoked key, the key
 * info endpoint vouches for the rest, and `answer` serves the model requests.
 */
function fakeOpenRouter(answer: (request: { path: string; key: string }) => Response | Promise<Response>) {
  const revoked = new Set<string>();
  const requests: { path: string; key: string }[] = [];
  const state: { keyInfoDown: boolean; onKeyInfo?: () => Promise<void> } = { keyInfoDown: false };
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).replace(OPENROUTER, "");
    const key = (new Headers(init?.headers).get("authorization") ?? "").replace("Bearer ", "");
    // Titles and other side jobs are not what these tests watch.
    const sideJob = path === "/chat/completions" && !String(init?.body).includes('"stream":true');
    if (!sideJob) requests.push({ path, key });
    if (path === "/key") await state.onKeyInfo?.();
    if (path === "/key" && state.keyInfoDown) throw new TypeError("network down");
    if (revoked.has(key)) return refusal(401, "User not found.");
    if (path === "/key") return Response.json({ data: { label: "test" } });
    if (sideJob) return refusal(400, "not expected");
    return await answer({ path, key });
  });
  const keysUsed = (path: string) => requests.filter((r) => r.path === path).map((r) => r.key);
  return { revoked, state, keysUsed, clear: () => requests.splice(0) };
}

const saveKey = (t: T, apiKey: string) =>
  t.withIdentity(BOB).action(api.modelKeys.manage.save, { ...PROVIDER, apiKey });

const savedKey = async (t: T) =>
  (await t.withIdentity(BOB).query(api.modelKeys.manage.settings, PROVIDER))?.key;

const send = (t: T, content: string, options?: { model: string }) =>
  t.withIdentity(BOB).mutation(api.messages.sendUserMessage, {
    content,
    ...(options ? { options: { ...options, thinking: false, search: false } } : {}),
  });

const getReply = (t: T, id: Id<"messages">) => t.run((ctx) => ctx.db.get(id));

/** Runs every scheduled function, moving the fake clock when one waits on it. */
const settle = (t: T) => t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(20));

// Load the turn's module graph once, outside any timer pump (see
// membership/deferredAccess.test.ts: a cold load can outlast the pump cap).
beforeAll(async () => {
  const entries = ["/convex/messages.ts", "/convex/inference.ts", "/convex/membership/turnAccess.ts"];
  await Promise.all(entries.map((path) => modules[path]!()));
}, 120_000);

beforeEach(() => {
  vi.useFakeTimers();
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  vi.stubEnv("MODEL_KEY_ENCRYPTION_KEY", btoa(String.fromCharCode(...bytes)));
  vi.stubEnv("OPENROUTER_API_KEY", "");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("OpenRouter refuses the person's saved key during a turn", () => {
  test("the reply is the add-a-key prompt and the key reads invalid in Settings", async () => {
    const t = setup();
    const openRouter = fakeOpenRouter(() => reply("Check the condenser fan."));
    await saveKey(t, BOB_KEY);
    openRouter.revoked.add(BOB_KEY);

    const { assistantId } = await send(t, "why is the walk-in warm");
    await settle(t);

    expect(await getReply(t, assistantId)).toMatchObject({ status: "error", content: KEY_TURNED_DOWN });
    expect(await savedKey(t)).toMatchObject({ status: "invalid", last4: "0001" });
  });

  test("Try again then runs on the shared key", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", SHARED_KEY);
    const t = setup();
    const openRouter = fakeOpenRouter(() => reply("Check the condenser fan."));
    await saveKey(t, BOB_KEY);
    openRouter.revoked.add(BOB_KEY);
    const { threadId, assistantId } = await send(t, "why is the walk-in warm");
    await settle(t);
    expect((await getReply(t, assistantId))?.content).toBe(KEY_TURNED_DOWN);

    openRouter.clear();
    await t.withIdentity(BOB).mutation(api.messages.resetAssistantMessage, { threadId, messageId: assistantId });
    await settle(t);

    expect(openRouter.keysUsed("/chat/completions")).toEqual([SHARED_KEY]);
    expect(openRouter.keysUsed("/key")).toEqual([]);
    expect(await getReply(t, assistantId)).toMatchObject({ status: "complete", content: "Check the condenser fan." });
  });

  test("the prompt still shows when the key can't be marked", async () => {
    const t = setup();
    const openRouter = fakeOpenRouter(() => reply("Check the condenser fan."));
    await saveKey(t, BOB_KEY);
    openRouter.revoked.add(BOB_KEY);
    // The saved key can't be read back once the encryption key is gone.
    openRouter.state.onKeyInfo = async () => void vi.stubEnv("MODEL_KEY_ENCRYPTION_KEY", "");

    const { assistantId } = await send(t, "why is the walk-in warm");
    await settle(t);

    expect(await getReply(t, assistantId)).toMatchObject({ status: "error", content: KEY_TURNED_DOWN });
  });

  test("a message queued behind the failed reply doesn't start on the dead key", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", SHARED_KEY);
    const t = setup();
    const openRouter = fakeOpenRouter(() => reply("Check the condenser fan."));
    await saveKey(t, BOB_KEY);
    openRouter.revoked.add(BOB_KEY);
    openRouter.clear();

    const { threadId } = await send(t, "why is the walk-in warm");
    await t.withIdentity(BOB).mutation(api.messageQueue.enqueue, { threadId, content: "and the ice machine" });
    await settle(t);

    // Settling the first reply starts the queued one in the same write, so
    // the key has to be marked before that.
    expect(openRouter.keysUsed("/chat/completions")).toEqual([BOB_KEY, SHARED_KEY]);
  });

  test("a key revoked between steps keeps the work already on screen", async () => {
    const t = setup();
    const openRouter = fakeOpenRouter(() => {
      openRouter.revoked.add(BOB_KEY);
      return toolCall("calculate", { expression: "38 + 4" });
    });
    await saveKey(t, BOB_KEY);

    const { assistantId } = await send(t, "what is 38 plus 4");
    await settle(t);

    const row = await getReply(t, assistantId);
    expect(row).toMatchObject({ status: "error", content: KEY_TURNED_DOWN });
    expect(row?.phases).toEqual([expect.objectContaining({ kind: "calc", result: "42" })]);
    expect(await savedKey(t)).toMatchObject({ status: "invalid" });
  });

  test("a picture turn gets the same prompt", async () => {
    const t = setup();
    const openRouter = fakeOpenRouter(() => refusal(500, "not expected"));
    await saveKey(t, BOB_KEY);
    openRouter.revoked.add(BOB_KEY);

    const { assistantId } = await send(t, "a walk-in cooler", { model: "Image" });
    await settle(t);

    expect(openRouter.keysUsed("/images")).toEqual([BOB_KEY]);
    expect(await getReply(t, assistantId)).toMatchObject({ status: "error", content: KEY_TURNED_DOWN });
    expect(await savedKey(t)).toMatchObject({ status: "invalid" });
  });

  test("a key replaced while the turn ran is left alone", async () => {
    const t = setup();
    const openRouter = fakeOpenRouter(async () => {
      await saveKey(t, BOB_NEW_KEY);
      openRouter.revoked.add(BOB_KEY);
      return refusal(401, "User not found.");
    });
    await saveKey(t, BOB_KEY);

    const { assistantId } = await send(t, "why is the walk-in warm");
    await settle(t);

    expect((await getReply(t, assistantId))?.content).toBe(KEY_TURNED_DOWN);
    expect(await savedKey(t)).toMatchObject({ status: "valid", last4: "0002" });
  });

  test("when OpenRouter can't confirm it, the key goes back to unchecked", async () => {
    const t = setup();
    const openRouter = fakeOpenRouter(() => reply("Check the condenser fan."));
    await saveKey(t, BOB_KEY);
    openRouter.revoked.add(BOB_KEY);
    openRouter.state.keyInfoDown = true;

    const { assistantId } = await send(t, "why is the walk-in warm");
    await settle(t);

    expect(await getReply(t, assistantId)).toMatchObject({ status: "error", content: KEY_NOT_CHECKED });
    expect(await savedKey(t)).toMatchObject({ status: "unverified" });
  });
});

describe("a refused reply's own key check gets no answer, and a newer one is already saved", () => {
  const nextMessage = async (t: T, openRouter: ReturnType<typeof fakeOpenRouter>, threadId: Id<"threads">) => {
    openRouter.clear();
    vi.setSystemTime(Date.now() + 5_000);
    await t.withIdentity(BOB).mutation(api.messages.sendUserMessage, { threadId, content: "and now" });
    await settle(t);
  };

  /** The reply is refused, and Check again gets its answer before the reply's own check gives up. */
  async function checkAgainMeanwhile(answer: "valid" | "invalid") {
    vi.stubEnv("OPENROUTER_API_KEY", SHARED_KEY);
    const t = setup();
    const openRouter = fakeOpenRouter(() => reply("Check the condenser fan."));
    await saveKey(t, BOB_KEY);
    openRouter.revoked.add(BOB_KEY);
    let checkAgain: unknown;
    openRouter.state.onKeyInfo = async () => {
      openRouter.state.onKeyInfo = undefined;
      vi.setSystemTime(Date.now() + 2_000);
      if (answer === "valid") openRouter.revoked.clear();
      checkAgain = await t.withIdentity(BOB).action(api.modelKeys.manage.recheck, PROVIDER);
      vi.setSystemTime(Date.now() + 5_000);
      openRouter.state.keyInfoDown = true;
    };
    const { threadId, assistantId } = await send(t, "why is the walk-in warm");
    await settle(t);
    expect(await getReply(t, assistantId)).toMatchObject({ status: "error", content: KEY_NOT_CHECKED });
    expect(checkAgain).toMatchObject({ status: answer });
    return { t, openRouter, threadId, checkAgain };
  }

  test("Check again said the key works: that stands, and the next message uses it", async () => {
    const { t, openRouter, threadId, checkAgain } = await checkAgainMeanwhile("valid");
    expect(await savedKey(t)).toEqual(checkAgain);

    await nextMessage(t, openRouter, threadId);
    expect(openRouter.keysUsed("/key")).toEqual([]);
    expect(openRouter.keysUsed("/chat/completions")).toEqual([BOB_KEY]);
  });

  test("Check again said the key is refused: that stands, and the next message doesn't wait to ask", async () => {
    const { t, openRouter, threadId } = await checkAgainMeanwhile("invalid");
    expect(await savedKey(t)).toMatchObject({ status: "invalid" });

    await nextMessage(t, openRouter, threadId);
    expect(openRouter.keysUsed("/key")).toEqual([]);
    expect(openRouter.keysUsed("/chat/completions")).toEqual([SHARED_KEY]);
  });

  test("another chat had already found the key refused: that stands too", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", SHARED_KEY);
    const t = setup();
    const openRouter = fakeOpenRouter(async ({ key }) => {
      if (key === SHARED_KEY) return reply("Check the condenser fan.");
      openRouter.revoked.add(BOB_KEY);
      await send(t, "and the ice machine");
      await vi.waitFor(async () => expect((await savedKey(t))?.status).toBe("invalid"));
      openRouter.state.keyInfoDown = true;
      return refusal(401, "User not found.");
    });
    await saveKey(t, BOB_KEY);

    const { threadId, assistantId } = await send(t, "why is the walk-in warm");
    await settle(t);
    expect(await getReply(t, assistantId)).toMatchObject({ status: "error", content: KEY_NOT_CHECKED });
    expect(await savedKey(t)).toMatchObject({ status: "invalid" });

    await nextMessage(t, openRouter, threadId);
    expect(openRouter.keysUsed("/key")).toEqual([]);
    expect(openRouter.keysUsed("/chat/completions")).toEqual([SHARED_KEY]);
  });
});

describe("the reply moves on while the key check waits", () => {
  const stop = (t: T, threadId: Id<"threads">, messageId: Id<"messages">) =>
    t.withIdentity(BOB).mutation(api.messages.updateAssistantMessage, { threadId, messageId, content: "", status: "stopped" });

  test.each([
    { turn: "a chat reply", options: undefined },
    { turn: "a picture", options: { model: "Image" } },
  ])("Stop stays a stop for $turn", async ({ options }) => {
    const t = setup();
    const openRouter = fakeOpenRouter(() => reply("Check the condenser fan."));
    await saveKey(t, BOB_KEY);
    openRouter.revoked.add(BOB_KEY);
    const { threadId, assistantId } = await send(t, "why is the walk-in warm", options);
    openRouter.state.onKeyInfo = async () => {
      await stop(t, threadId, assistantId);
    };
    await settle(t);

    expect(await getReply(t, assistantId)).toMatchObject({ status: "stopped" });
    expect(await savedKey(t)).toMatchObject({ status: "invalid" });
  });

  test("a second run isn't overwritten by the first one's failure", async () => {
    const t = setup();
    const openRouter = fakeOpenRouter(() => reply("Check the condenser fan."));
    await saveKey(t, BOB_KEY);
    openRouter.revoked.add(BOB_KEY);
    const { threadId, assistantId } = await send(t, "why is the walk-in warm");
    openRouter.state.onKeyInfo = async () => {
      openRouter.state.onKeyInfo = undefined;
      openRouter.revoked.clear();
      await stop(t, threadId, assistantId);
      await t.withIdentity(BOB).mutation(api.messages.resetAssistantMessage, { threadId, messageId: assistantId });
      await vi.waitFor(async () => expect((await getReply(t, assistantId))?.status).toBe("complete"));
    };
    await settle(t);

    expect(await getReply(t, assistantId)).toMatchObject({ status: "complete", content: "Check the condenser fan." });
  });
});

describe("OpenRouter's own trouble", () => {
  test("a 401 after a retried 503 still counts", async () => {
    const t = setup();
    const openRouter = fakeOpenRouter(() => {
      openRouter.revoked.add(BOB_KEY);
      return refusal(503, "busy");
    });
    await saveKey(t, BOB_KEY);

    const { assistantId } = await send(t, "why is the walk-in warm");
    await settle(t);

    expect(await getReply(t, assistantId)).toMatchObject({ status: "error", content: KEY_TURNED_DOWN });
    expect(await savedKey(t)).toMatchObject({ status: "invalid" });
  });

  test.each([
    { name: "a rate limit", code: 429, message: "Rate limit exceeded." },
    { name: "an outage", code: 503, message: "No provider is available." },
  ])("$name ($code) is tried again, then shown, and the key is left alone", async ({ code, message }) => {
    const t = setup();
    const openRouter = fakeOpenRouter(() => refusal(code, message));
    await saveKey(t, BOB_KEY);
    openRouter.clear();

    const { assistantId } = await send(t, "why is the walk-in warm");
    await settle(t);

    expect(await getReply(t, assistantId)).toMatchObject({
      status: "error",
      content: expect.stringContaining(message),
    });
    expect(openRouter.keysUsed("/chat/completions").length).toBeGreaterThan(1);
    expect(openRouter.keysUsed("/key")).toEqual([]);
    expect(await savedKey(t)).toMatchObject({ status: "valid" });
  });

  test("a good key turned down during an outage comes back on its own", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", SHARED_KEY);
    const t = setup();
    const openRouter = fakeOpenRouter(() => reply("Check the condenser fan."));
    await saveKey(t, BOB_KEY);
    openRouter.revoked.add(BOB_KEY);
    const { threadId } = await send(t, "why is the walk-in warm");
    await settle(t);
    expect(await savedKey(t)).toMatchObject({ status: "invalid" });

    openRouter.revoked.clear();
    openRouter.clear();
    vi.setSystemTime(Date.now() + 2 * 60_000);
    await t.withIdentity(BOB).mutation(api.messages.sendUserMessage, { threadId, content: "and now" });
    await settle(t);

    expect(openRouter.keysUsed("/chat/completions")).toEqual([BOB_KEY]);
    expect(await savedKey(t)).toMatchObject({ status: "valid" });
  });
});

describe("a working key survives failures that aren't about it", () => {
  test.each([402, 403])("a picture turn refused with a %i", async (code) => {
    const t = setup();
    const openRouter = fakeOpenRouter(() => refusal(code, "Not this one."));
    await saveKey(t, BOB_KEY);
    openRouter.clear();

    await send(t, "a walk-in cooler", { model: "Image" });
    await settle(t);

    expect(await savedKey(t)).toMatchObject({ status: "valid" });
    expect(openRouter.keysUsed("/key")).toEqual([]);
  });

  test.each([
    { name: "out of credits", code: 402, message: "This request requires more credits." },
    { name: "over the key's own budget", code: 403, message: "Key limit exceeded (daily limit)." },
    { name: "flagged by moderation", code: 403, message: "Your input was flagged." },
  ])("$name ($code)", async ({ code, message }) => {
    const t = setup();
    const openRouter = fakeOpenRouter(() => refusal(code, message));
    await saveKey(t, BOB_KEY);
    openRouter.clear();

    const { assistantId } = await send(t, "why is the walk-in warm");
    await settle(t);

    expect(await getReply(t, assistantId)).toMatchObject({
      status: "error",
      content: `AI provider error: ${message}`,
    });
    expect(await savedKey(t)).toMatchObject({ status: "valid" });
    expect(openRouter.keysUsed("/key")).toEqual([]);
  });

  test("a 401 from a provider key linked inside their OpenRouter account", async () => {
    const t = setup();
    fakeOpenRouter(() => refusal(401, "Incorrect API key provided.", { provider_name: "OpenAI" }));
    await saveKey(t, BOB_KEY);

    const { assistantId } = await send(t, "why is the walk-in warm");
    await settle(t);

    expect(await getReply(t, assistantId)).toMatchObject({
      status: "error",
      content: "AI provider error: [OpenAI] Incorrect API key provided.",
    });
    expect(await savedKey(t)).toMatchObject({ status: "valid" });
  });

  test("the shared key being refused is never blamed on the person's key", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", SHARED_KEY);
    const t = setup();
    const openRouter = fakeOpenRouter(() => reply("Check the condenser fan."));
    openRouter.revoked.add(SHARED_KEY);

    const { assistantId } = await send(t, "why is the walk-in warm");
    await settle(t);

    expect(await getReply(t, assistantId)).toMatchObject({
      status: "error",
      content: "AI provider error: User not found.",
    });
    expect(openRouter.keysUsed("/key")).toEqual([]);
  });
});
