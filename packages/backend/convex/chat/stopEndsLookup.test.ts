/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import { ACCESS_ENDED_NOTICE } from "../membership/guard";
import schema from "../schema";

/* A reply that ends while FES Directory is still looking takes the lookup with
   it. Left running, the lookup keeps its card loading on a stopped reply, asks
   the directory again, and holds the reply's place among the background jobs. */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const BOB = { subject: "bob", issuer: ISSUER, tokenIdentifier: `${ISSUER}|bob` };
const DIRECTORY = "https://fes.directory/mcp/fes";
const SECOND = 1_000;

// Waits use real time, and a busy CI machine can take seconds to load the backend.
vi.setConfig({ testTimeout: 30_000 });

function setup() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  return t;
}
type T = ReturnType<typeof setup>;

type Lookup = { sentAt: number; cancelledAt?: number };
type Answer = (signal?: AbortSignal | null) => Promise<Response>;

/** Answers after `ms`, or fails at once when the request is cancelled. */
const after = (ms: number, response: () => Response, signal?: AbortSignal | null) =>
  new Promise<Response>((resolve, reject) => {
    const timer = setTimeout(() => resolve(response()), ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(signal.reason);
    });
  });

const SEARCH = {
  index: 0,
  id: "call_1",
  type: "function",
  function: { name: "search_companies", arguments: '{"zip":"94538"}' },
};

/** The model's part of the reply: one lookup, asked for as it streams. */
function modelAsksForLookup() {
  const choices = [
    { index: 0, delta: { role: "assistant", tool_calls: [SEARCH] } },
    { index: 0, delta: {}, finish_reason: "tool_calls" },
  ];
  const events = choices.map((choice) => {
    const chunk = { id: "gen-1", object: "chat.completion.chunk", created: 1, model: "test/model", choices: [choice] };
    return `data: ${JSON.stringify(chunk)}\n\n`;
  });
  return new Response(`${events.join("")}data: [DONE]\n\n`, {
    headers: { "content-type": "text/event-stream" },
  });
}

/** Answers each lookup with `answer`. Gives back when each one went out and
 *  when we cancelled it. */
function fakeOutside(answer: Answer) {
  const lookups: Lookup[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const { id, method, stream } = JSON.parse(String(init?.body ?? "{}"));
    if (String(input) !== DIRECTORY) {
      // The other model requests (a title for the chat) are not what is tested.
      return stream ? modelAsksForLookup() : Response.json({}, { status: 400 });
    }
    if (method === "initialize") return Response.json({ jsonrpc: "2.0", id, result: {} });
    if (method !== "tools/call") return new Response(null, { status: 202 });
    const lookup: Lookup = { sentAt: Date.now() };
    lookups.push(lookup);
    init?.signal?.addEventListener("abort", () => (lookup.cancelledAt = Date.now()));
    return await answer(init?.signal);
  });
  return lookups;
}

/** How long a lookup was waited for before we cancelled it. */
const waited = ({ sentAt, cancelledAt = Infinity }: Lookup) => cancelledAt - sentAt;

async function ask(t: T) {
  const bob = t.withIdentity(BOB);
  const { threadId, assistantId, streamId } = await bob.mutation(api.messages.sendUserMessage, {
    content: "who fixes walk-ins near 94538",
  });
  return {
    reply: () => t.run((ctx) => ctx.db.get(assistantId)),
    stop: () =>
      bob.mutation(api.messages.updateAssistantMessage, {
        threadId,
        messageId: assistantId,
        streamId: streamId as string,
        content: "",
        status: "stopped",
      }),
  };
}

/** Runs every background job to its end, moving the clock when one waits on it. */
const settle = (t: T) => t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(20));

// Load the turn's module graph once, outside any timer pump (see
// membership/deferredAccess.test.ts: a cold load can outlast the pump cap).
beforeAll(async () => {
  const entries = ["/convex/messages.ts", "/convex/inference.ts", "/convex/membership/turnAccess.ts"];
  await Promise.all(entries.map((path) => modules[path]!()));
}, 120_000);

beforeEach(() => {
  vi.useFakeTimers();
  // A fake, split so the secret scan doesn't read it as a real key.
  vi.stubEnv("OPENROUTER_API_KEY", "sk-or-" + "test-shared");
  vi.stubEnv("FES_DIRECTORY_MCP_URL", DIRECTORY);
  vi.stubEnv("FES_ACCESS_MODE", "public");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

test("Stop ends a lookup the directory hasn't answered", async () => {
  const t = setup();
  const lookups = fakeOutside(async (signal) => {
    await chat.stop();
    return await after(60 * SECOND, () => new Response(), signal);
  });
  const chat = await ask(t);
  await settle(t);

  expect(await chat.reply()).toMatchObject({ status: "stopped", phases: [] });
  expect(lookups).toHaveLength(1);
  expect(waited(lookups[0]!)).toBeLessThanOrEqual(2 * SECOND);
});

test("a lookup that fails after Stop isn't tried again", async () => {
  const t = setup();
  const lookups = fakeOutside(async (signal) => {
    if (lookups.length === 1) await chat.stop();
    return await after(3 * SECOND, () => new Response("bad gateway", { status: 502 }), signal);
  });
  const chat = await ask(t);
  await settle(t);

  expect(await chat.reply()).toMatchObject({ status: "stopped", phases: [] });
  expect(lookups).toHaveLength(1);
});

test("a reply that ends with the person's access doesn't blame the directory", async () => {
  const t = setup();
  const lookups = fakeOutside(async (signal) => {
    vi.stubEnv("FES_ACCESS_MODE", "invite_only");
    return await after(60 * SECOND, () => new Response(), signal);
  });
  const { reply } = await ask(t);
  await settle(t);

  expect(await reply()).toMatchObject({ status: "complete", content: ACCESS_ENDED_NOTICE, phases: [] });
  expect(waited(lookups[0]!)).toBeLessThanOrEqual(7 * SECOND);
});
