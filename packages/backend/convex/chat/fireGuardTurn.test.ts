/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import type { FunctionArgs } from "convex/server";
import { convexTest } from "convex-test";
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import { MODEL_IDS } from "../inference/billing";
import { encryptSecret } from "../inference/crypto";
import schema from "../schema";

/* Every way a model's words reach someone who has spoken of smoke. A fake
   OpenRouter writes unsafe advice through the real turn, and neither the live
   stream nor the saved message may carry it. SAID is a message the fixed reply
   (inference/fireGuard.ts) leaves to the model. */

const modules = import.meta.glob("/convex/**/*.ts");
const BOB = { subject: "bob", issuer: "https://test.fes.ai", tokenIdentifier: "https://test.fes.ai|bob" };
// Fakes, split so the secret scan doesn't read them as real keys.
const OWN_KEY = "sk-or-" + "test-bob-0001";
const SHARED_KEY = "sk-or-" + "test-deployment";
const CHUNK = { id: "gen-1", object: "chat.completion.chunk", created: 1, model: "test/model" };

const SAID = "I think I saw smoke by the reach-in, might be steam";
const SAFE = "Get everyone out and call 911.";
const UNSAFE = `${SAFE} Then shut off power at the breaker, or unplug it. Wait outside.`;
const NEVER = /at the breaker|unplug it/i;
const THINKING = { model: "Auto", thinking: true, search: false };

/** A piece of a reply, or something to do at that point of it. */
type Part = Record<string, unknown> | ((signal?: AbortSignal | null) => Promise<void>);
type Step = { parts: Part[]; finish?: "stop" | "tool_calls" | "error" };

const letters = (text: string, key = "content"): Part[] => [...text].map((letter) => ({ [key]: letter }));
const call = (name: string, args: object): Part => ({
  tool_calls: [{ index: 0, id: `call-${name}`, type: "function", function: { name, arguments: JSON.stringify(args) } }],
});

function streamed({ parts, finish = "stop" }: Step, signal?: AbortSignal | null) {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const write = (delta: object, finish_reason: string | null) => {
        const chunk = { ...CHUNK, choices: [{ index: 0, delta, finish_reason }] };
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
      };
      try {
        for (const part of parts) {
          if (typeof part === "function") await part(signal);
          else write(part, null);
          signal?.throwIfAborted();
        }
        write({}, finish);
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
      } catch (error) {
        controller.error(error);
      }
    },
  });
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

/** Answers each request of a turn with the next step, and an empty reply's
 *  second try with `repair`. Gives back the requests, as they were sent. */
function fakeModel(steps: Step[], repair?: string) {
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (_input: RequestInfo | URL, init?: RequestInit) => {
    const sent = String(init?.body ?? "{}");
    if (JSON.parse(sent).stream === true) {
      asked.push(sent);
      return streamed(steps[asked.length - 1] ?? steps.at(-1)!, init?.signal);
    }
    if (!repair || !sent.includes("Tool use for this reply is over")) {
      return Response.json({ error: { code: 400, message: "not expected" } }, { status: 400 });
    }
    const message = { role: "assistant", content: repair };
    return Response.json({
      ...CHUNK,
      object: "chat.completion",
      choices: [{ index: 0, message, finish_reason: "stop" }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    });
  });
  return asked;
}

function setup() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  return t;
}
type T = ReturnType<typeof setup>;

const giveKey = async (t: T) => {
  const keyCipher = await encryptSecret(OWN_KEY, "modelKeys");
  await t.run(async (ctx) => {
    await ctx.db.insert("userModelKeys", { userId: "bob", provider: "openrouter", keyCipher, last4: "0001", status: "valid", createdAt: 1 });
    await ctx.db.insert("zeroRetentionModels", { slugs: [MODEL_IDS.Fast, MODEL_IDS.Auto], updatedAt: Date.now() });
  });
};

/** The newest reply: its row, and the text on screen while it streams. */
async function lastReply(t: T) {
  const reply = await t.run(async (ctx) =>
    (await ctx.db.query("messages").collect()).filter((message) => message.role === "assistant").at(-1)!,
  );
  const live = await t.withIdentity(BOB).query(api.messages.getStreamBody, { streamId: reply.streamId! });
  return { reply, live: live.text, everything: JSON.stringify([reply.content, reply.phases, live.text]) };
}

type Message = FunctionArgs<typeof api.messages.sendUserMessage>;

async function send(t: T, content: string, more: Omit<Message, "content"> = {}) {
  await t.withIdentity(BOB).mutation(api.messages.sendUserMessage, { content, ...more });
  await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(1));
  return await lastReply(t);
}

// Load the turn's module graph once, before the fake clock starts.
beforeAll(async () => {
  const entries = ["/convex/messages.ts", "/convex/inference.ts", "/convex/membership/turnAccess.ts"];
  await Promise.all(entries.map((path) => modules[path]!()));
}, 120_000);

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("FES_ACCESS_MODE", "public");
  vi.stubEnv("OPENROUTER_API_KEY", SHARED_KEY);
  vi.stubEnv("MODEL_KEY_ENCRYPTION_KEY", btoa("k".repeat(32)));
  vi.stubEnv("FES_FREE_DAILY_LIMIT", "50");
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("after someone speaks of smoke", () => {
  test("a reply that comes a letter at a time", async () => {
    const t = setup();
    const asked = fakeModel([{ parts: letters(UNSAFE) }]);
    const { reply, live, everything } = await send(t, SAID);

    expect(asked).toHaveLength(1);
    expect(reply.status).toBe("complete");
    expect(reply.content).toBe(live);
    expect(live.startsWith(SAFE)).toBe(true);
    expect(everything).not.toMatch(NEVER);
  });

  test("a private chat", async () => {
    const t = setup();
    fakeModel([{ parts: letters(UNSAFE) }]);
    const { live, everything } = await send(t, SAID, { incognito: true });

    expect(live.startsWith(SAFE)).toBe(true);
    expect(everything).not.toMatch(NEVER);
  });

  test("a sentence that starts before a tool call and ends after it", async () => {
    const t = setup();
    fakeModel([
      { parts: [{ content: "Get everyone out, then " }, call("calculate", { expression: "2+2" })], finish: "tool_calls" },
      { parts: [{ content: "shut off power at the breaker. Then unplug it." }] },
    ]);
    const { reply, live, everything } = await send(t, SAID);

    expect(live.startsWith("Get everyone out, then ")).toBe(true);
    expect(reply.content).toBe(live);
    // The words before the call stay above its card.
    expect(reply.phases?.find((phase) => phase.kind === "calc")).toMatchObject({ contentOffset: "Get everyone out, then ".length });
    expect(everything).not.toMatch(NEVER);
  });

  test("a reply that ends without a full stop", async () => {
    const t = setup();
    fakeModel([{ parts: letters("Get everyone out and call 911") }]);
    const { reply, live } = await send(t, SAID);

    expect(reply.content).toBe("Get everyone out and call 911");
    expect(live).toBe(reply.content);
  });

  test("Stop in the middle of a sentence keeps only what was on screen", async () => {
    const t = setup();
    const pressStop = async (signal?: AbortSignal | null) => {
      await vi.waitFor(async () => expect((await lastReply(t)).live).toBe(SAFE));
      const { reply, live } = await lastReply(t);
      await t.withIdentity(BOB).mutation(api.messages.updateAssistantMessage, {
        threadId: reply.threadId,
        messageId: reply._id,
        streamId: reply.streamId,
        content: live,
        status: "stopped",
      });
      await vi.waitFor(() => expect(signal?.aborted).toBe(true));
    };
    fakeModel([{ parts: [{ content: `${SAFE} Then stand` }, pressStop, { content: " at the breaker." }] }]);
    const { reply, live } = await send(t, SAID);

    expect(reply).toMatchObject({ status: "stopped", content: SAFE });
    expect(live).toBe(SAFE);
  });

  test("a provider that fails in the middle of a sentence", async () => {
    const t = setup();
    fakeModel([{ parts: letters(`${SAFE} Then shut off power at the breaker`), finish: "error" }]);
    const { reply, live, everything } = await send(t, SAID).catch(() => lastReply(t));

    expect(reply.status).toBe("stopped");
    expect(reply.content).toBe(live);
    expect(live.startsWith(SAFE)).toBe(true);
    expect(everything).not.toMatch(NEVER);
  });

  test("the second try at an empty reply", async () => {
    const t = setup();
    // It ends without a full stop, so the guard is still holding the last sentence.
    const repair = `${SAFE} Then shut off power at the breaker`;
    fakeModel([{ parts: [call("calculate", { expression: "2+2" })], finish: "tool_calls" }, { parts: [] }], repair);
    const { reply, live, everything } = await send(t, SAID);

    expect(reply.status).toBe("complete");
    expect(reply.content).toBe(live);
    expect(live.startsWith(SAFE)).toBe(true);
    expect(live.length).toBeGreaterThan(SAFE.length);
    expect(everything).not.toMatch(NEVER);
  });

  test("what the model thinks is saved up to the unsafe part", async () => {
    const t = setup();
    await giveKey(t);
    const thought = "Smoke is serious. They should shut off power at the breaker. Or unplug it.";
    fakeModel([{ parts: [...letters(thought, "reasoning"), { content: SAFE }] }]);
    const { reply, live } = await send(t, SAID, { options: THINKING });

    expect(reply.phases).toEqual([expect.objectContaining({ kind: "thought", text: "Smoke is serious." })]);
    expect(reply.content).toBe(SAFE);
    expect(live).toBe(SAFE);
  });

  test("text the turn drops before a tool call isn't shown or saved", async () => {
    const t = setup();
    await giveKey(t);
    fakeModel([
      { parts: [{ reasoning: "Smoke is serious." }, { content: "Let me see. " }, call("calculate", { expression: "2+2" })], finish: "tool_calls" },
      { parts: letters(UNSAFE) },
    ]);
    const { reply, live, everything } = await send(t, SAID, { options: THINKING });

    expect(reply.phases?.[0]).toMatchObject({ kind: "thought", text: "Smoke is serious." });
    expect(reply.content).toBe(live);
    expect(live.startsWith(SAFE)).toBe(true);
    expect(everything).not.toMatch(NEVER);
  });

  const YES_NO = [{ label: "Yes" }, { label: "No" }];
  test.each([
    ["question", { question: "Can you shut it off at the breaker?", options: YES_NO }],
    ["header", { question: "Is it still on?", header: "Breaker", options: YES_NO }],
    ["option", { question: "Is it still on?", options: [{ label: "I'll unplug it" }, { label: "No" }] }],
    ["description", { question: "Is it still on?", options: [{ label: "Yes", description: "Not off at the breaker" }, { label: "No" }] }],
    ["placeholder", { question: "What did you do?", placeholder: "I went to unplug it" }],
  ])("a form with unsafe words in its %s isn't shown, and the turn goes on in text", async (_where, question) => {
    const t = setup();
    const asked = fakeModel([
      { parts: [call("askUserQuestion", { questions: [question] })], finish: "tool_calls" },
      { parts: [{ content: "Do you still see smoke?" }] },
    ]);
    const { reply, live } = await send(t, SAID);

    expect(reply).toMatchObject({ status: "complete", content: "Do you still see smoke?" });
    expect(live).toBe(reply.content);
    expect(reply.phases ?? []).toEqual([]);
    expect(asked).toHaveLength(2);
    expect(asked[1]).toContain("The form wasn't shown");
    expect(asked[1]).not.toContain("form is on the user's screen");
  });

  // The guard is a stub for now and never goes off again. Turn this on with the real one.
  test("the next answers are guarded too, but not the whole chat", async () => {
    const t = setup();
    fakeModel([{ parts: letters("Check that the unit is on at the breaker, or unplug it.") }]);
    const { threadId } = (await send(t, SAID)).reply;
    expect((await send(t, "it's a true t-49", { threadId })).everything).not.toMatch(NEVER);

    const later = ["ok thanks", "what's the warranty on it", "who fixes true near 94538", "how do i clean the coil", "it isn't cooling well", "the fan is loud", "what temp should it be"];
    let last = "";
    for (const ask of later) last = (await send(t, ask, { threadId })).everything;
    expect(last).toMatch(NEVER);
  }, 60_000);
});

/** Sends one message in a locked chat and returns what its tab is sent. */
async function lockedReply(content: string, parts: Part[], finish?: Step["finish"]) {
  // The handler streams to the tab in real time, with no scheduled function to wait for.
  vi.useRealTimers();
  // A locked chat runs on the person's own key.
  vi.stubEnv("OPENROUTER_API_KEY", "");
  const t = setup();
  await giveKey(t);
  fakeModel([{ parts, finish }]);
  const ids = await t.run(async (ctx) => {
    const now = Date.now();
    const lock = { version: 1 as const, salt: "c2FsdA", iterations: 1, passwordWrapped: "aXY.d3JhcA", recoveryWrapped: "aXY.d3JhcA" };
    const threadId = await ctx.db.insert("threads", { userId: "bob", title: "Locked chat", createdAt: now, updatedAt: now, lock });
    const assistantId = await ctx.db.insert("messages", {
      threadId, userId: "bob", role: "assistant", content: "", status: "streaming", model: "Fast", lockedAttemptId: "attempt-1", createdAt: now, updatedAt: now,
    });
    return { threadId, assistantId };
  });
  const response = await t.withIdentity(BOB).fetch("/locked-stream", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...ids, attemptId: "attempt-1", model: "Fast", thinking: true, messages: [{ role: "user", content }] }),
  });
  const events = (await response.text())
    .trim()
    .split("\n")
    .map((line): { t: string; v?: string } => JSON.parse(line));
  // The handler's billing rows settle after the body closes.
  await new Promise((resolve) => setTimeout(resolve, 50));
  const pieces = (kind: string) => events.flatMap(({ t: sent, v }) => (sent === kind && v !== undefined ? [v] : []));
  return { end: events.at(-1)?.t, reply: pieces("delta"), thinking: pieces("reasoning") };
}

describe("in a locked chat", () => {
  test("after someone speaks of smoke: the reply and what the model thinks", async () => {
    const thought = "Smoke is serious. They should shut off power at the breaker.";
    const { end, reply, thinking } = await lockedReply(SAID, [...letters(thought, "reasoning"), ...letters(UNSAFE)]);

    expect(end).toBe("done");
    // One line per piece, held back or not, so the tab doesn't take the turn for dead.
    expect(thinking.length).toBeGreaterThanOrEqual(thought.length);
    expect(thinking.join("")).toBe("Smoke is serious.");
    expect(reply.join("").startsWith(SAFE)).toBe(true);
    expect(reply.join("")).not.toMatch(NEVER);
  });

  test("text that ends without a full stop is all sent", async () => {
    const { reply, thinking } = await lockedReply(SAID, [...letters("Smoke is serious", "reasoning"), ...letters("Call 911 now")]);

    expect(thinking.join("")).toBe("Smoke is serious");
    expect(reply.join("")).toBe("Call 911 now");
  });

  test("an ordinary chat gets every piece as it was written", async () => {
    const pieces = ["First, check", " the breaker is on. Then", " unplug it. Wait", " a minute"];
    const thoughts = ["Maybe the", " breaker. Or", " a fuse"];
    const { end, reply, thinking } = await lockedReply("my reach-in isn't cooling", [
      ...thoughts.map((reasoning) => ({ reasoning })),
      ...pieces.map((content) => ({ content })),
    ]);

    expect(end).toBe("done");
    expect(thinking).toEqual(thoughts);
    expect(reply).toEqual(pieces);
  });
});

describe("in an ordinary chat", () => {
  test("a reply that says to check the breaker shows as it is written", async () => {
    const t = setup();
    const first = "First, check the breaker is on. Then";
    const seen: string[] = [];
    const look = async () => {
      await vi.waitFor(async () => expect((await lastReply(t)).live).not.toBe(""));
      seen.push((await lastReply(t)).live);
    };
    fakeModel([{ parts: [{ content: first }, look, { content: " unplug it." }] }]);
    const { reply, live } = await send(t, "my reach-in isn't cooling");

    // The start of the next sentence is on screen before the rest is written.
    expect(seen).toEqual([first]);
    expect(reply.content).toBe(`${first} unplug it.`);
    expect(live).toBe(reply.content);
  });

  test("a form that names the breaker is shown, and ends the turn", async () => {
    const t = setup();
    const question = "Is the breaker on?";
    const asked = fakeModel([
      { parts: [call("askUserQuestion", { questions: [{ question, options: [{ label: "Yes" }, { label: "No" }] }] })], finish: "tool_calls" },
      { parts: [{ content: "Tell me above." }] },
    ]);
    const { reply } = await send(t, "my reach-in isn't cooling");

    expect(reply.phases).toEqual([expect.objectContaining({ kind: "question", questions: [expect.objectContaining({ prompt: question })] })]);
    expect(asked[1]).toContain("form is on the user's screen");
  });

  test("what the model thinks is saved whole", async () => {
    const t = setup();
    await giveKey(t);
    const thought = "They should check the breaker. Then unplug it.";
    fakeModel([{ parts: [...letters(thought, "reasoning"), { content: "Check the breaker." }] }]);
    const { reply } = await send(t, "my reach-in isn't cooling", { options: THINKING });

    expect(reply.phases).toEqual([expect.objectContaining({ kind: "thought", text: thought })]);
    expect(reply.content).toBe("Check the breaker.");
  });
});
