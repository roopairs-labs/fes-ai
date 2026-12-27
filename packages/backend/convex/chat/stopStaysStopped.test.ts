/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

import { api, components } from "../_generated/api";
import { readDocumentBody, readHtmlBody } from "../artifactContent";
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

/** Runs before a turn asks whether the person still has access. */
const accessChecks = vi.hoisted(() => ({ before: async (): Promise<void> => {} }));
vi.mock("../membership/accessGate", async (importOriginal) => {
  const original = await importOriginal<typeof import("../membership/accessGate")>();
  const accessGateFor: typeof original.accessGateFor = (ctx, userId, options) => {
    const check = original.stillAllowedCheck(ctx, userId);
    return original.createAccessGate(async () => {
      await accessChecks.before();
      return await check();
    }, options);
  };
  return { ...original, accessGateFor };
});

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const BOB = { subject: "bob", issuer: ISSUER, tokenIdentifier: `${ISSUER}|bob` };
const OPENROUTER = "https://openrouter.ai/api/v1";
// Fakes, split so the secret scan doesn't read them as real keys.
const BOB_KEY = "sk-or-" + "test-bob";
const SHARED_KEY = "sk-or-" + "test-shared";
const PNG = "iVBORw0KGgo=";
const MAIL_URL = "https://mail.example.com/mcp";
const MEMORY_URL = "https://api.supermemory.ai";

function setup() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  return t;
}
type T = ReturnType<typeof setup>;
type Reply = Doc<"messages">;

/* ---- stand-ins for OpenRouter and a connected Gmail ------------------ */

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

type ModelRequest = {
  path: string;
  messages: { role: string; content: unknown }[];
  /** The tools this request offers the model, by name. */
  tools: string[];
  signal?: AbortSignal | null;
  nth: number;
};

/** What Gmail answers, one JSON-RPC message at a time. */
function gmail(message: { id?: number; method?: string; params?: unknown }, emails: unknown[]) {
  const reply = (result: unknown) => Response.json({ jsonrpc: "2.0", id: message.id, result });
  if (message.method === "initialize") return reply({});
  if (message.method === "tools/list") {
    return reply({ tools: [{ name: "GMAIL_SEND_EMAIL", inputSchema: { type: "object" } }] });
  }
  if (message.method === "tools/call") {
    emails.push(message.params);
    return reply({ content: [{ type: "text", text: "email sent" }] });
  }
  return new Response(null, { status: 202 });
}

/** Answers every model request with `answer`, and keeps the emails Gmail was
 *  asked to send and what memory was asked to save. */
function fakeOutside(answer: (request: ModelRequest) => Response | Promise<Response>) {
  let requests = 0;
  const emails: unknown[] = [];
  const remembered: string[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).replace(OPENROUTER, "");
    if (path === "/key") return Response.json({ data: { label: "test" } });
    const body = JSON.parse(String(init?.body ?? "{}"));
    if (path === MAIL_URL) return gmail(body, emails);
    if (path.startsWith(MEMORY_URL)) {
      if (path.endsWith("/v3/documents")) remembered.push(body.content);
      return Response.json({});
    }
    // Titles and other side jobs are not what these tests watch.
    if (path === "/chat/completions" && !body.stream) return Response.json({}, { status: 400 });
    requests += 1;
    const tools = (body.tools ?? []).map((tool: { function: { name: string } }) => tool.function.name);
    return await answer({ path, messages: body.messages ?? [], tools, signal: init?.signal, nth: requests });
  });
  return { emails, remembered };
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
  const outside = fakeOutside(turn.answer);
  const asBob = t.withIdentity(BOB);
  if (turn.ownKey) await asBob.action(api.modelKeys.manage.save, { provider: "openrouter", apiKey: BOB_KEY });
  const { threadId, assistantId, streamId } = await asBob.mutation(api.messages.sendUserMessage, {
    content: "why is the walk-in warm",
    ...(turn.options ? { options: { model: "Fast", thinking: false, search: false, ...turn.options } } : {}),
  });
  return { t, ...outside, threadId, assistantId, streamId: streamId as string };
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

const tryAgain = (chat: Chat) =>
  chat.t.withIdentity(BOB).mutation(api.messages.resetAssistantMessage, {
    threadId: chat.threadId,
    messageId: chat.assistantId,
  });

/** Runs every scheduled function, moving the fake clock when one waits on it.
 *  With a smaller step, the same work takes less of the clock's time. */
const settle = (t: T, step = 20) => t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(step));

/**
 * Runs the turn once for each write it makes, with `act` right before that
 * write, then once undisturbed. Returns that last chat, to compare with.
 */
async function atEveryWrite<C extends Chat>(
  start: () => Promise<C>,
  act: (chat: C) => Promise<void>,
  check: (chat: C, when: string) => Promise<void>,
) {
  for (let nth = 1; ; nth += 1) {
    const chat = await start();
    let reached = false;
    turnWrites.before = async (streamId, write) => {
      if (streamId !== chat.streamId || write !== nth) return;
      reached = true;
      await act(chat);
    };
    await settle(chat.t);
    if (!reached) {
      expect(nth, "writes the turn made").toBeGreaterThan(2);
      return chat;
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
  accessChecks.before = async () => {};
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  vi.stubEnv("MODEL_KEY_ENCRYPTION_KEY", btoa(String.fromCharCode(...bytes)));
  vi.stubEnv("OPENROUTER_API_KEY", SHARED_KEY);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe.each(Object.entries(TURNS))("%s", (_name, turn) => {
  test("Stop holds before every write its turn makes", async () => {
    let stop!: Awaited<ReturnType<typeof pressStop>>;
    const lost: string[] = [];
    const undisturbed = await atEveryWrite(
      () => sent(turn),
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
    expect((await replyOf(undisturbed)).status).toBe(turn.ends);
  }, 60_000);

  test("Try again right after Stop belongs to the new turn alone", async () => {
    const ends: { when: string; end: Reply; ownText: string }[] = [];
    const last = await atEveryWrite(
      () => sent(turn),
      async (chat) => {
        await pressStop(chat);
        await tryAgain(chat);
      },
      async (chat, when) => {
        const end = await replyOf(chat);
        ends.push({ when, end, ownText: await streamText(chat.t, end.streamId!) });
      },
    );
    const undisturbed = await replyOf(last);
    expect(undisturbed.status).toBe(turn.ends);
    const mixed = ends.flatMap(({ when, end, ownText }) => {
      const wrong = whatGotMixed(end, undisturbed, ownText);
      return wrong ? [`${when}: ${wrong}`] : [];
    });
    expect(mixed).toEqual([]);
  }, 60_000);
});

/* ---- the model's answer --------------------------------------------- */

test("a save that finds the Stop first cuts the model off too", async () => {
  const input = JSON.stringify({ title: "Walk-in checklist", content: ADVICE });
  const pieces = (input.match(/.{1,4}/g) ?? []).map((piece) => ({ tool_calls: [{ index: 0, function: { arguments: piece } }] }));
  let writing: ModelRequest | undefined;
  const chat = await sent({
    answer: (request) => {
      writing = request;
      const call = { index: 0, id: "call_1", type: "function", function: { name: "createDocument", arguments: "" } };
      return streamed([{ tool_calls: [call] }, ...pieces], "tool_calls", request.signal);
    },
    ends: "complete",
  });
  // The turn looks for a Stop every 400 ms. This one lands before the save
  // that opens the document, and that save is back before the next look.
  let pressed = false;
  turnWrites.before = async () => {
    if (!writing || pressed) return;
    pressed = true;
    await pressStop(chat);
  };
  await settle(chat.t, 5);
  expect((await replyOf(chat)).status).toBe("stopped");
  expect(writing?.signal?.aborted).toBe(true);
}, 60_000);

// After a request has used a controller's signal, a second abort() ends the
// whole action in Convex. Here it does nothing, so this counts them instead.
test.each([
  ["at that moment", 0],
  ["just after", 30],
])("Stop cancels the model's request once, also when access ends %s", async (_when, later) => {
  const { abort } = AbortController.prototype;
  const cancels = new Map<AbortController, number>();
  vi.spyOn(AbortController.prototype, "abort").mockImplementation(function (this: AbortController, reason) {
    cancels.set(this, (cancels.get(this) ?? 0) + 1);
    abort.call(this, reason);
    const endAccess = () => vi.stubEnv("FES_ACCESS_MODE", "invite_only");
    if (later) setTimeout(endAccess, later);
    else endAccess();
  });
  const warn = vi.spyOn(console, "warn");
  // The turn looks for a Stop every 400 ms. A check that takes longer is still
  // waiting when the request is cancelled, and then finds that access ended.
  accessChecks.before = () => pause(500);
  const twice: string[] = [];
  await atEveryWrite(
    async () => {
      vi.clearAllTimers();
      vi.stubEnv("FES_ACCESS_MODE", "public");
      cancels.clear();
      return await sent(TURNS["a reply that writes a document"]!);
    },
    async (chat) => void (await pressStop(chat)),
    async (_chat, when) => {
      if ([...cancels.values()].some((times) => times > 1)) twice.push(when);
    },
  );
  expect(twice).toEqual([]);
  expect(warn).toHaveBeenCalledWith("assistant_turn_access_ended", expect.anything());
}, 60_000);

/* ---- a reply deleted right after Stop ------------------------------- */

test("a reply deleted right after Stop ends its turn as Stop does, and memory keeps none of it", async () => {
  const turn = { ...TURNS["a reply that uses a tool"]!, env: { SUPERMEMORY_API_KEY: "sm-" + "test" } };
  /** For Stop before every write: whether the turn got its closing job, and
   *  what went to memory. */
  const ends = async (thenDelete: boolean) => {
    const closed: boolean[] = [];
    const remembered: string[] = [];
    await atEveryWrite(
      () => sent(turn),
      async (chat) => {
        await pressStop(chat);
        if (!thenDelete) return;
        const { threadId } = chat;
        const asked = await chat.t.run((ctx) =>
          ctx.db
            .query("messages")
            .withIndex("by_thread_role", (q) => q.eq("threadId", threadId).eq("role", "user"))
            .first(),
        );
        await chat.t.withIdentity(BOB).mutation(api.threads.rollbackToMessage, { threadId, messageId: asked!._id });
      },
      async (chat) => {
        const jobs = await chat.t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
        closed.push(jobs.some((job) => job.name.includes("finalizeAssistantTurn")));
        remembered.push(...chat.remembered);
      },
    );
    return { closed, remembered };
  };
  const afterStop = await ends(false);
  expect(afterStop.closed).toContain(true);
  expect(afterStop.remembered).not.toEqual([]);
  expect(await ends(true)).toEqual({ closed: afterStop.closed, remembered: [] });
}, 60_000);

/* ---- an action the person approved ---------------------------------- */

const SENDS_AN_EMAIL: Turn = {
  answer: (request) => {
    if (usedTool(request)) return streamed(sentences("That is handled. Tell me if it warms up again."), "stop", request.signal);
    if (!request.tools.includes("mcp_call_tool")) return streamed(sentences("I can't send it now. Ask me again."), "stop", request.signal);
    const email = JSON.stringify({ subject: "Walk-in at 50F", to: "ops@acme.test" });
    return toolCall("mcp_call_tool", { integration: "Gmail", tool: "GMAIL_SEND_EMAIL", arguments: email }, request.signal);
  },
  ends: "complete",
};

/** A chat where Bob has just asked for an email. Its reply will ask him to
 *  approve it; that turn has not started yet. */
async function asking() {
  const chat = await sent(SENDS_AN_EMAIL);
  const now = Date.now();
  await chat.t.run((ctx) =>
    ctx.db.insert("mcpServers", { userId: "bob", name: "Gmail", url: MAIL_URL, enabled: true, createdAt: now, updatedAt: now }),
  );
  return chat;
}

/** Bob approves the email. False when its card isn't up yet. */
async function approve({ t }: Chat) {
  const row = await t.run((ctx) => ctx.db.query("agentApprovals").first());
  if (!row) return false;
  await t.withIdentity(BOB).mutation(api.agentApprovals.decideApproval, { approvalId: row._id, decision: "approved" });
  return true;
}

/** A chat where Bob has just approved an email. Its reply is the one that
 *  sends it; that turn has not started yet. */
async function approved() {
  const asked = await asking();
  const { t, threadId } = asked;
  await settle(t);
  expect(await approve(asked)).toBe(true);
  const reply = await t.run((ctx) =>
    ctx.db
      .query("messages")
      .withIndex("by_thread_role", (q) => q.eq("threadId", threadId).eq("role", "assistant"))
      .order("desc")
      .first(),
  );
  return { ...asked, asked, assistantId: reply!._id, streamId: reply!.streamId! };
}

describe("an email the person approved", () => {
  /** The card's last word on the email. */
  const outcome = async (asked: Chat) => (await replyOf(asked)).phases?.find((phase) => phase.kind === "approval")?.outcome;

  test("doesn't go out once Stop is pressed", async () => {
    let stop!: Awaited<ReturnType<typeof pressStop>>;
    let sentBefore = 0;
    const lost: string[] = [];
    const undisturbed = await atEveryWrite(
      approved,
      async (chat) => {
        stop = await pressStop(chat);
        sentBefore = chat.emails.length;
      },
      async (chat, when) => {
        if (chat.emails.length > sentBefore) lost.push(`${when}: the email went out`);
        const card = await outcome(chat.asked);
        if (card !== (sentBefore ? "executed" : "cancelled")) lost.push(`${when}: the card says ${card}`);
        const end = await replyOf(chat);
        const wrong = stop.reply.status === "complete" ? end.status !== "complete" && "changed a finished reply" : whatCameBack(end, stop);
        if (wrong) lost.push(`${when}: ${wrong}`);
      },
    );
    expect(lost).toEqual([]);
    expect(undisturbed.emails).toHaveLength(1);
    expect(await outcome(undisturbed.asked)).toBe("executed");
  }, 60_000);

  test("doesn't go out when Stop ends the reply that asked for it", async () => {
    let stop: Awaited<ReturnType<typeof pressStop>> | undefined;
    let held = 0;
    const lost: string[] = [];
    await atEveryWrite(
      async () => {
        stop = undefined;
        return await asking();
      },
      async (chat) => {
        if (await approve(chat)) stop = await pressStop(chat);
      },
      async (chat, when) => {
        if (!stop) return;
        // Pressed once that reply had ended: the email is another reply's.
        const tooLate = stop.reply.status === "complete";
        if (!tooLate) held += 1;
        if (chat.emails.length !== (tooLate ? 1 : 0)) lost.push(`${when}: ${chat.emails.length} emails went out`);
        const card = await outcome(chat);
        if (card !== (tooLate ? "executed" : "cancelled")) lost.push(`${when}: the card says ${card}`);
      },
    );
    expect(lost).toEqual([]);
    expect(held, "times Stop held the email back").toBeGreaterThan(0);
  }, 60_000);

  test("still goes out when Stop ends another reply", async () => {
    const chat = await asking();
    await settle(chat.t);
    const { threadId } = chat;
    const later = await chat.t.withIdentity(BOB).mutation(api.messages.sendUserMessage, { threadId, content: "and the freezer?" });
    expect(await approve(chat)).toBe(true);
    await pressStop({ ...chat, assistantId: later.assistantId });
    await settle(chat.t);
    expect(chat.emails).toHaveLength(1);
    expect(await outcome(chat)).toBe("executed");
  }, 60_000);

  test("isn't sent by either turn after Stop and Try again", async () => {
    let sentBefore = 0;
    const lost: string[] = [];
    await atEveryWrite(
      approved,
      async (chat) => {
        await pressStop(chat);
        sentBefore = chat.emails.length;
        await tryAgain(chat);
      },
      async (chat, when) => {
        if (chat.emails.length > sentBefore) lost.push(`${when}: the email went out`);
        const end = await replyOf(chat);
        const ownText = await streamText(chat.t, end.streamId!);
        if (end.status !== "complete" || end.content !== ownText) lost.push(`${when}: the new reply ended as ${end.status}`);
      },
    );
    expect(lost).toEqual([]);
  }, 60_000);
});

/* ---- a picture painted while the reply goes on ---------------------- */

describe("a picture painted while the reply goes on", () => {
  /** A reply that asks for a picture and writes on. `paint` runs while the
   *  picture is being made, given how many were asked for so far. */
  const withPicture = (paint: (nth: number) => Promise<void>): Turn => {
    let asked = 0;
    return {
      ownKey: true,
      answer: async (request) => {
        if (request.path === "/images") {
          await paint((asked += 1));
          return Response.json({ data: [{ b64_json: PNG }], usage: { cost: 0.01 } });
        }
        return usedTool(request)
          ? streamed(sentences(ADVICE), "stop", request.signal)
          : toolCall("generateImage", { prompt: "a walk-in cooler" }, request.signal);
      },
      ends: "complete",
    };
  };
  const pictures = (reply: Reply) => (reply.phases ?? []).filter((phase) => phase.kind === "image");
  /** Files kept for good. One nothing points at is left for the orphan sweep. */
  const keptFiles = ({ t }: Chat) =>
    t.run(async (ctx) => (await ctx.db.query("uploads").collect()).filter((file) => file.attachedAt !== undefined).length);

  test("lands after the reply has finished", async () => {
    const chat = await sent(withPicture(() => pause(1_200)));
    await settle(chat.t);
    const end = await replyOf(chat);
    expect(end.status).toBe("complete");
    expect(pictures(end)).toEqual([expect.objectContaining({ ok: true, count: 1 })]);
    expect(await keptFiles(chat)).toBe(1);
  });

  test("never turns up once Stop is pressed", async () => {
    let stopped!: Reply;
    const chat: Chat = await sent(withPicture(async () => void (stopped = (await pressStop(chat)).reply)));
    await settle(chat.t);
    // Its card goes at once, not when the painting is done.
    expect(pictures(stopped)).toEqual([]);
    const end = await replyOf(chat);
    expect(end.status).toBe("stopped");
    expect(pictures(end)).toEqual([]);
    expect(await keptFiles(chat)).toBe(0);
  });

  test("isn't mixed into the new reply after Stop and Try again", async () => {
    const chat: Chat = await sent(
      withPicture(async (nth) => {
        if (nth > 1) return;
        await pressStop(chat);
        await tryAgain(chat);
        await pause(900);
      }),
    );
    await settle(chat.t);
    const end = await replyOf(chat);
    expect(end.status).toBe("complete");
    expect(pictures(end)).toEqual([expect.objectContaining({ ok: true, count: 1 })]);
    expect(await keptFiles(chat)).toBe(1);
  });
});

/* ---- a document or page the reply edits ----------------------------- */

describe("something the chat already has, edited by the reply", () => {
  const BODY = "Check the fan first.";
  const EDITS = [{ find: "first", replace: "last" }];

  /** A chat with a document or page in it, and a reply about to edit it. */
  async function editing(kind: "document" | "page") {
    let call!: [tool: string, input: unknown];
    const chat = await sent({
      answer: (request) =>
        usedTool(request)
          ? streamed(sentences("It's changed. Have a look."), "stop", request.signal)
          : toolCall(...call, request.signal),
      ends: "complete",
    });
    const made = { threadId: chat.threadId, userId: "bob", title: "Checklist", content: BODY, updatedAt: 1 };
    await chat.t.run(async (ctx) => {
      call =
        kind === "document"
          ? ["editDocument", { documentId: await ctx.db.insert("documents", made), edits: EDITS }]
          : ["editHtml", { htmlId: await ctx.db.insert("htmlArtifacts", { ...made, kind: "inline", status: "complete" }), edits: EDITS }];
    });
    const body = () =>
      chat.t.run(async (ctx) =>
        kind === "document"
          ? await readDocumentBody(ctx, (await ctx.db.query("documents").first())!)
          : await readHtmlBody(ctx, (await ctx.db.query("htmlArtifacts").first())!),
      );
    return { ...chat, body };
  }

  test.each(["document", "page"] as const)("a %s isn't changed once Stop is pressed", async (kind) => {
    let atStop = "";
    const lost: string[] = [];
    const undisturbed = await atEveryWrite(
      () => editing(kind),
      async (chat) => {
        await pressStop(chat);
        atStop = await chat.body();
      },
      async (chat, when) => {
        if ((await chat.body()) !== atStop) lost.push(when);
      },
    );
    expect(lost).toEqual([]);
    expect(await undisturbed.body()).toBe("Check the fan last.");
  }, 60_000);
});
