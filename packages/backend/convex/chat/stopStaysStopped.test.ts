/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

import { api, components } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { ActionCtx } from "../_generated/server";
import schema from "../schema";

/* Stop holds whenever it lands. The turn behind a reply keeps running for a
   moment after Stop, and every write it still makes is a chance to bring the
   reply back. So these tests press Stop right before each write a turn makes,
   one run per write, and check how the reply ends. */

/** Runs before a turn's nth write, counted from 1 for each stream. */
const turnWrites = vi.hoisted(() => ({
  before: async (_streamId: string, _write: number): Promise<void> => {},
}));
vi.mock("/convex/inference/stream.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("../inference/stream")>();
  const runAssistantTurn: typeof original.runAssistantTurn = async (ctx, args) => {
    let write = 0;
    const runMutation = async (...call: unknown[]) => {
      write += 1;
      await turnWrites.before(args.streamId, write);
      return await (ctx.runMutation as (...call: unknown[]) => Promise<unknown>)(...call);
    };
    await original.runAssistantTurn({ ...ctx, runMutation } as ActionCtx, args);
  };
  return { ...original, runAssistantTurn };
});

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const BOB = { subject: "bob", issuer: ISSUER, tokenIdentifier: `${ISSUER}|bob` };
const OPENROUTER = "https://openrouter.ai/api/v1";
// Fakes, split so the secret scan doesn't read them as real keys.
const BOB_KEY = "sk-or-" + "test-bob";
const SHARED_KEY = "sk-or-" + "test-shared";
const PNG = "iVBORw0KGgo=";

function setup() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  return t;
}
type T = ReturnType<typeof setup>;
type Reply = Doc<"messages">;

/* ---- a stand-in for OpenRouter -------------------------------------- */

const chunkBase = { id: "gen-1", object: "chat.completion.chunk", created: 1, model: "test/model" };
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** One streamed answer, a part every 100 ms, cut off by an abort like the real one. */
function streamed(deltas: Record<string, unknown>[], finishReason: string, signal?: AbortSignal | null) {
  const encoder = new TextEncoder();
  const parts = [
    ...deltas.map((delta) => ({ delta: { role: "assistant", ...delta }, finish_reason: null })),
    { delta: {}, finish_reason: finishReason },
  ];
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        for (const [index, part] of parts.entries()) {
          await pause(100);
          signal?.throwIfAborted();
          const usage = { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30, cost: 0.001 };
          const last = index === parts.length - 1;
          const chunk = { ...chunkBase, choices: [{ index: 0, ...part }], ...(last ? { usage } : {}) };
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
        }
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
      } catch (error) {
        controller.error(error);
      }
    },
  });
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

const toolCall = (name: string, input: unknown, signal?: AbortSignal | null) =>
  streamed(
    [{ tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name, arguments: JSON.stringify(input) } }] }],
    "tool_calls",
    signal,
  );
const sentences = (text: string) => text.split(/(?<=\.) /).map((sentence) => ({ content: `${sentence} ` }));

type ModelRequest = { messages: { role: string; content: unknown }[]; signal?: AbortSignal | null; nth: number };

/** Answers every model request with `answer`, and counts them. */
function fakeOpenRouter(answer: (request: ModelRequest) => Response | Promise<Response>) {
  let requests = 0;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).replace(OPENROUTER, "");
    if (path === "/key") return Response.json({ data: { label: "test" } });
    const body = JSON.parse(String(init?.body ?? "{}"));
    // Titles and other side jobs are not what these tests watch.
    if (path === "/chat/completions" && !body.stream) return Response.json({}, { status: 400 });
    requests += 1;
    return await answer({ messages: body.messages ?? [], signal: init?.signal, nth: requests });
  });
  return { count: () => requests };
}

/* ---- the turns under test ------------------------------------------- */

type Turn = {
  options?: { model?: string; thinking?: boolean };
  env?: Record<string, string>;
  ownKey?: boolean;
  answer: (request: ModelRequest) => Response | Promise<Response>;
  ends: "complete" | "error";
};

const usedTool = (request: ModelRequest) => request.messages.some((message) => message.role === "tool");
const ADVICE = "Check the condenser fan. Then clean the coil. Then look at the door gasket. Call for service if it stays warm.";

const TURNS: Record<string, Turn> = {
  "a plain reply": {
    answer: ({ nth, signal }) => streamed(sentences(`Visit ${nth}. ${ADVICE}`), "stop", signal),
    ends: "complete",
  },
  "a reply that thinks first": {
    options: { thinking: true },
    ownKey: true,
    answer: ({ nth, signal }) =>
      streamed(
        [{ reasoning: "Warm walk-in." }, { reasoning: " Likely airflow." }, ...sentences(`Visit ${nth}. ${ADVICE}`)],
        "stop",
        signal,
      ),
    ends: "complete",
  },
  "a reply that uses a tool": {
    answer: (request) =>
      usedTool(request)
        ? streamed(sentences(`Total ${JSON.stringify(request.messages.at(-1)?.content).match(/\d+/)?.[0]}. ${ADVICE}`), "stop", request.signal)
        : toolCall("calculate", { expression: `${request.nth} * 100` }, request.signal),
    ends: "complete",
  },
  "a reply that writes a document": {
    answer: (request) =>
      usedTool(request)
        ? streamed(sentences("The checklist is ready. Open it on the right."), "stop", request.signal)
        : toolCall("createDocument", { title: "Walk-in checklist", content: ADVICE }, request.signal),
    ends: "complete",
  },
  "a picture": {
    options: { model: "Image" },
    ownKey: true,
    answer: async () => {
      await pause(300);
      return Response.json({ data: [{ b64_json: PNG }], usage: { cost: 0.01 } });
    },
    ends: "complete",
  },
  "a reply the model refuses": {
    ownKey: true,
    answer: () => Response.json({ error: { code: 402, message: "This request requires more credits." } }, { status: 402 }),
    ends: "error",
  },
  "a reply over today's free limit": {
    env: { FES_FREE_DAILY_LIMIT: "0" },
    answer: () => Response.json({}, { status: 500 }),
    ends: "error",
  },
  "a reply with no key to run on": {
    env: { OPENROUTER_API_KEY: "" },
    answer: () => Response.json({}, { status: 500 }),
    ends: "error",
  },
};

/** A chat whose first message was just sent; its turn has not started yet. */
async function sent(turn: Turn) {
  for (const [name, value] of Object.entries(turn.env ?? {})) vi.stubEnv(name, value);
  const t = setup();
  const openRouter = fakeOpenRouter(turn.answer);
  const asBob = t.withIdentity(BOB);
  if (turn.ownKey) await asBob.action(api.modelKeys.manage.save, { provider: "openrouter", apiKey: BOB_KEY });
  const { threadId, assistantId, streamId } = await asBob.mutation(api.messages.sendUserMessage, {
    content: "why is the walk-in warm",
    ...(turn.options ? { options: { model: "Fast", thinking: false, search: false, ...turn.options } } : {}),
  });
  return { t, openRouter, threadId, assistantId, streamId: streamId as string };
}
type Chat = Awaited<ReturnType<typeof sent>>;

const replyOf = async ({ t, assistantId }: Chat) => (await t.run((ctx) => ctx.db.get(assistantId)))!;
const streamText = async (t: T, streamId: string) =>
  (await t.query(components.persistentTextStreaming.lib.getStreamText, { streamId })).text;

/** Stop, with the text a tab a little behind the stream has on screen. */
async function pressStop(chat: Chat) {
  const streamId = (await replyOf(chat)).streamId!;
  const live = await streamText(chat.t, streamId);
  const painted = live.slice(0, Math.floor(live.length * 0.7));
  await chat.t.withIdentity(BOB).mutation(api.messages.updateAssistantMessage, {
    threadId: chat.threadId,
    messageId: chat.assistantId,
    streamId,
    content: painted,
    status: "stopped",
  });
  return { painted, reply: await replyOf(chat) };
}

/** Runs every scheduled function, moving the fake clock when one waits on it. */
const settle = (t: T) => t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(20));

/**
 * Runs the turn once for each write it makes, with `act` right before that
 * write, then once undisturbed. Returns that last reply, to compare with.
 */
async function atEveryWrite(turn: Turn, act: (chat: Chat) => Promise<void>, check: (chat: Chat, when: string) => Promise<void>) {
  for (let nth = 1; ; nth += 1) {
    const chat = await sent(turn);
    let reached = false;
    turnWrites.before = async (streamId, write) => {
      if (streamId !== chat.streamId || write !== nth) return;
      reached = true;
      await act(chat);
    };
    await settle(chat.t);
    if (!reached) {
      const undisturbed = await replyOf(chat);
      expect(undisturbed.status).toBe(turn.ends);
      expect(nth, "writes the turn made").toBeGreaterThan(2);
      return undisturbed;
    }
    await check(chat, `before write ${nth}`);
  }
}

/** Kinds a stopped turn may settle where they stood instead of dropping. */
const KEPT_AS_FAR_AS_THEY_GOT = new Set(["thought", "document", "html"]);

/** What the stopped reply shows that it shouldn't, or null when Stop held. */
function whatCameBack(end: Reply, stop: { painted: string; reply: Reply }) {
  if (end.status !== "stopped") return `ended as ${end.status}`;
  if (end.content !== stop.painted) return "saved text that wasn't on screen";
  const added = (end.phases ?? []).find(
    (phase) =>
      !(stop.reply.phases ?? []).some(
        (was) =>
          JSON.stringify(was) === JSON.stringify(phase) ||
          (was.pending && was.kind === phase.kind && KEPT_AS_FAR_AS_THEY_GOT.has(was.kind)),
      ),
  );
  if (added) return `a ${added.kind} card appeared`;
  if ((end.attachments ?? []).length > (stop.reply.attachments ?? []).length) return "a picture appeared";
  return null;
}

/** What the first turn left on a reply that was started over, or null. */
function whatGotMixed(end: Reply, expected: Reply, ownText: string) {
  if (end.status !== expected.status) return `ended as ${end.status}, not ${expected.status}`;
  if (end.status === "complete" && end.content !== ownText) return "holds the first turn's text";
  const kinds = (reply: Reply) => (reply.phases ?? []).map((phase) => `${phase.kind}${phase.pending ? " (pending)" : ""}`).join(", ");
  if (kinds(end) !== kinds(expected)) return `has the cards [${kinds(end)}], not [${kinds(expected)}]`;
  if ((end.attachments ?? []).length !== (expected.attachments ?? []).length) return "has the first turn's picture";
  return null;
}

// Load the turn's module graph once, outside any timer pump (see
// membership/deferredAccess.test.ts: a cold load can outlast the pump cap).
beforeAll(async () => {
  const entries = ["/convex/messages.ts", "/convex/inference.ts", "/convex/membership/turnAccess.ts"];
  await Promise.all(entries.map((path) => modules[path]!()));
}, 120_000);

beforeEach(() => {
  vi.useFakeTimers();
  turnWrites.before = async () => {};
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  vi.stubEnv("MODEL_KEY_ENCRYPTION_KEY", btoa(String.fromCharCode(...bytes)));
  vi.stubEnv("OPENROUTER_API_KEY", SHARED_KEY);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe.each(Object.entries(TURNS))("%s", (_name, turn) => {
  test("Stop holds before every write its turn makes", async () => {
    let stop!: Awaited<ReturnType<typeof pressStop>>;
    const lost: string[] = [];
    await atEveryWrite(
      turn,
      async (chat) => void (stop = await pressStop(chat)),
      async (chat, when) => {
        const end = await replyOf(chat);
        // Pressed once the reply had ended: there was nothing left to stop.
        const tooLate = stop.reply.status === turn.ends;
        const wrong = tooLate ? end.status !== turn.ends && "changed a finished reply" : whatCameBack(end, stop);
        if (wrong) lost.push(`${when}: ${wrong}`);
      },
    );
    expect(lost).toEqual([]);
  }, 60_000);

  test("Try again right after Stop belongs to the new turn alone", async () => {
    const ends: { when: string; end: Reply; ownText: string }[] = [];
    const undisturbed = await atEveryWrite(
      turn,
      async (chat) => {
        await pressStop(chat);
        await chat.t.withIdentity(BOB).mutation(api.messages.resetAssistantMessage, {
          threadId: chat.threadId,
          messageId: chat.assistantId,
        });
      },
      async (chat, when) => {
        const end = await replyOf(chat);
        ends.push({ when, end, ownText: await streamText(chat.t, end.streamId!) });
      },
    );
    const mixed = ends.flatMap(({ when, end, ownText }) => {
      const wrong = whatGotMixed(end, undisturbed, ownText);
      return wrong ? [`${when}: ${wrong}`] : [];
    });
    expect(mixed).toEqual([]);
  }, 60_000);
});
