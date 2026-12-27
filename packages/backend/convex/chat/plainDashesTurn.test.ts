/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import { MODEL_IDS } from "../inference/billing";
import { encryptSecret } from "../inference/crypto";
import schema from "../schema";

/* A model that writes em dashes anyway. A fake OpenRouter streams a reply cut
   in the middle of them, through the real turn code of a normal and a locked
   chat. Neither the live stream nor the saved message may carry one. */

const modules = import.meta.glob("/convex/**/*.ts");
const BOB = { subject: "bob", issuer: "https://test.fes.ai", tokenIdentifier: "https://test.fes.ai|bob" };
const CHAT_COMPLETIONS = "https://openrouter.ai/api/v1/chat/completions";
// Fake, split so the secret scan doesn't read it as a real key.
const MODEL_KEY = "sk-or-" + "test-key";

const WRITTEN = ["Start with **Acme**", "\u2014", "4 miles away. Type `a \u2014", " b` ", "\u2014 then call."];
const SHOWN = "Start with **Acme** - 4 miles away. Type `a \u2014 b` - then call.";

type Step = { written: string[]; callsTool?: boolean };
const CALCULATE = {
  tool_calls: [{ index: 0, id: "call-1", type: "function", function: { name: "calculate", arguments: '{"expression":"2+2"}' } }],
};

/** Answers each model request in a turn with the next step. */
function fakeOpenRouter(steps: Step[]) {
  let request = 0;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const { stream } = JSON.parse(String(init?.body ?? "{}")) as { stream?: boolean };
    if (String(input) !== CHAT_COMPLETIONS || !stream) return new Response("not expected", { status: 400 });
    const chunk = (delta: object, finish_reason: string | null) =>
      `data: ${JSON.stringify({
        id: "gen-1",
        object: "chat.completion.chunk",
        created: 1,
        model: MODEL_IDS.Fast,
        choices: [{ index: 0, delta, finish_reason }],
      })}\n\n`;
    const { written, callsTool } = steps[request++]!;
    const body = [
      ...written.map((content) => chunk({ content }, null)),
      callsTool ? chunk(CALCULATE, "tool_calls") : chunk({}, "stop"),
      "data: [DONE]\n\n",
    ];
    return new Response(body.join(""), { status: 200, headers: { "content-type": "text/event-stream" } });
  });
}

function setup() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  return t;
}

beforeEach(() => {
  vi.stubEnv("MODEL_KEY_ENCRYPTION_KEY", btoa("k".repeat(32)));
  fakeOpenRouter([{ written: WRITTEN }]);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

/** Sends one message in a normal chat and returns the reply, live and saved. */
async function normalChatReply() {
  vi.stubEnv("OPENROUTER_API_KEY", MODEL_KEY);
  vi.useFakeTimers();
  const t = setup();
  const bob = t.withIdentity(BOB);
  const { assistantId, streamId } = await bob.mutation(api.messages.sendUserMessage, {
    content: "who repairs Hobart dishwashers near 94538?",
  });
  await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(0));

  const saved = await t.run((ctx) => ctx.db.get(assistantId));
  expect(saved?.status).toBe("complete");
  const live = await bob.query(api.messages.getStreamBody, { streamId });
  return { saved: saved?.content, live: live.text };
}

test("a normal chat streams and saves the reply without em dashes", async () => {
  expect(await normalChatReply()).toEqual({ saved: SHOWN, live: SHOWN });
}, 60_000);

test("code that opens the text after a tool card keeps its em dashes", async () => {
  fakeOpenRouter([
    { written: ["Let me work that out."], callsTool: true },
    { written: ['```js\nconst a = "x\u2014y";\n```\n\n', "Done \u2014 save it."] },
  ]);
  const shown = 'Let me work that out.```js\nconst a = "x\u2014y";\n```\n\nDone - save it.';
  expect(await normalChatReply()).toEqual({ saved: shown, live: shown });
}, 60_000);

test("a locked chat streams the reply without em dashes", async () => {
  const t = setup();
  const keyCipher = await encryptSecret(MODEL_KEY, "modelKeys");
  const ids = await t.run(async (ctx) => {
    const now = Date.now();
    await ctx.db.insert("userModelKeys", {
      userId: "bob",
      provider: "openrouter",
      keyCipher,
      last4: "-key",
      status: "valid",
      createdAt: now,
    });
    await ctx.db.insert("zeroRetentionModels", { slugs: [MODEL_IDS.Fast], updatedAt: now });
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

  const response = await t.withIdentity(BOB).fetch("/locked-stream", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      ...ids,
      attemptId: "attempt-1",
      model: "Fast",
      thinking: false,
      messages: [{ role: "user", content: "who repairs Hobart dishwashers near 94538?" }],
    }),
  });
  const events = (await response.text())
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { t: string; v?: string });
  // The handler's billing rows settle after the body closes.
  await new Promise((resolve) => setTimeout(resolve, 50));

  expect(events.at(-1)?.t).toBe("done");
  expect(events.map(({ t: kind, v }) => (kind === "delta" ? v : "")).join("")).toBe(SHOWN);
}, 60_000);
