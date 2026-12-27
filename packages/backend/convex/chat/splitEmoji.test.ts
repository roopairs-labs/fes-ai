/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { readDocumentBody, readHtmlBody } from "../artifactContent";
import schema from "../schema";

/* An emoji is two halves in JavaScript. Convex refuses text with only one of
   them, and so do the companies that run the models. A document or page is saved
   while the model still writes it, and long text is cut to fit, so either can
   land between the halves. The message still has to send, its reply to finish,
   and a search to find it. */

// Save after every piece the model sends.
vi.mock("../streamFlush", () => ({ streamFlushIntervalMs: () => 0 }));

const modules = import.meta.glob("/convex/**/*.ts");
const BOB = { subject: "bob", tokenIdentifier: "test|bob" };

type Syscalls = Record<"syscall" | "asyncSyscall", (name: string, args: string) => unknown>;
/** JSON writes a half by itself as an escape, and a whole emoji as it is. */
const HALF = /(?<!\\)(?:\\\\)*\\ud[89a-f]/;

/** Refuses half an emoji the way Convex does. The test database takes anything. */
function refuseHalves() {
  const { Convex } = globalThis as unknown as { Convex: Syscalls };
  const checked = (args: string) => {
    if (HALF.test(args)) throw new Error("unexpected end of hex escape");
    return args;
  };
  vi.stubGlobal("Convex", {
    syscall: (name: string, args: string) => Convex.syscall(name, checked(args)),
    asyncSyscall: async (name: string, args: string) => await Convex.asyncSyscall(name, checked(args)),
  });
}

function streamed(deltas: unknown[], finish: "tool_calls" | "stop"): Response {
  const base = { id: "gen-1", object: "chat.completion.chunk", created: 1, model: "test/model" };
  const chunks = [
    ...deltas.map((delta) => ({ ...base, choices: [{ index: 0, delta, finish_reason: null }] })),
    {
      ...base,
      choices: [{ index: 0, delta: {}, finish_reason: finish }],
      usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 },
    },
  ];
  const body = `${chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("")}data: [DONE]\n\n`;
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

type Turn = {
  /** What the person sends, one message after the other. */
  asks?: string[];
  /** What the model calls the chat. */
  names?: string;
  /** The tool it calls, with that call's input in the pieces it arrives in. */
  calls?: { tool: string; pieces: string[] };
  /** What it says, piece by piece. */
  says?: string[];
};

/** Sends messages in a new chat and reads back everything the last reply saved. */
async function send({ asks = ["Write up breakfast"], names = "Breakfast", calls, says = ["Here it is."] }: Turn) {
  const t = convexTest(schema, modules);
  streaming.register(t);
  refuseHalves();
  vi.stubGlobal("fetch", async (_url: unknown, init?: RequestInit) => {
    const body = String(init?.body ?? "{}");
    if (/\\ud[89a-f]/.test(body)) {
      return Response.json({ error: { code: 400, message: "no low surrogate in string" } }, { status: 400 });
    }
    const request = JSON.parse(body) as { stream?: boolean; messages?: { role: string }[] };
    if (!request.stream) {
      return Response.json({
        id: "gen-1",
        object: "chat.completion",
        created: 1,
        model: "test/model",
        choices: [{ index: 0, message: { role: "assistant", content: names }, finish_reason: "stop" }],
      });
    }
    if (!calls || request.messages?.some(({ role }) => role === "tool")) {
      return streamed(says.map((content) => ({ role: "assistant", content })), "stop");
    }
    const call = { index: 0, id: "call_1", type: "function", function: { name: calls.tool, arguments: "" } };
    return streamed(
      [
        { role: "assistant", tool_calls: [call] },
        ...calls.pieces.map((piece) => ({ tool_calls: [{ index: 0, function: { arguments: piece } }] })),
      ],
      "tool_calls",
    );
  });
  const bob = t.withIdentity(BOB);
  const ask = async (content: string, threadId?: Id<"threads">) => {
    const sent = await bob.mutation(api.messages.sendUserMessage, {
      ...(threadId ? { threadId } : {}),
      content,
      options: { model: "Fast", thinking: false, search: false },
    });
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(20));
    return sent;
  };
  let sent = await ask(asks[0]);
  for (const content of asks.slice(1)) sent = await ask(content, sent.threadId);
  const { threadId, assistantId, streamId } = sent;
  const { text: live } = await bob.query(api.messages.getStreamBody, { streamId });
  const saved = await t.run(async (ctx) => {
    const document = await ctx.db.query("documents").first();
    const page = await ctx.db.query("htmlArtifacts").first();
    return {
      chat: (await ctx.db.get(threadId))?.title,
      reply: await ctx.db.get(assistantId),
      title: (document ?? page)?.title,
      fileName: document?.fileName,
      body: document ? await readDocumentBody(ctx, document) : page ? await readHtmlBody(ctx, page) : undefined,
    };
  });
  return { bob, threadId, live, ...saved };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("OPENROUTER_API_KEY", "sk-or-" + "test-deployment");
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const TOOLS = [
  { tool: "createDocument", body: "content" },
  { tool: "createCodeDocument", body: "content" },
  { tool: "createInlineHtml", body: "html" },
  { tool: "createHtmlPage", body: "html" },
  { tool: "createReactArtifact", body: "code" },
];

describe("a reply finishes, with its emoji whole", () => {
  test.each(TOOLS)("when $tool is saved halfway through one", async ({ tool, body }) => {
    const input = String.raw`{"title":"Eggs \ud83c\udf73","fileName":"eggs-\ud83c\udf73.ts","language":"typescript","${body}":"export default () => \"\ud83c\udf73 for two\""}`;

    const saved = await send({ calls: { tool, pieces: [...input] } });

    expect(saved.reply).toMatchObject({ status: "complete", content: "Here it is." });
    expect(saved.title).toBe("Eggs 🍳");
    expect(saved.body).toContain("🍳 for two");
    if (tool === "createCodeDocument") expect(saved.fileName).toBe("eggs-🍳.ts");
  });

  test.each(TOOLS)("when the title of $tool is cut in the middle of one", async ({ tool, body }) => {
    const title = `${"a".repeat(119)}🍳`;
    const input = JSON.stringify({ title, fileName: "eggs.ts", language: "typescript", [body]: "export default () => 1" });

    const saved = await send({ calls: { tool, pieces: [input] } });

    expect(saved.reply).toMatchObject({ status: "complete", content: "Here it is." });
    expect(saved.title).toBe("a".repeat(119));
  });

  test.each(TOOLS)("when the model writes only half of one for $tool", async ({ tool, body }) => {
    const input = String.raw`{"title":"Eggs \ud83c","fileName":"eggs-\ud83c.ts","language":"typescript","${body}":"export default () => \"\ud83c for two\""}`;

    const saved = await send({ calls: { tool, pieces: [input] } });

    expect(saved.reply).toMatchObject({ status: "complete", content: "Here it is." });
    expect(saved.title?.trim()).toBe("Eggs");
    expect(saved.body).toContain(" for two");
  });

  test("when a page breaks off and its title is cut in the middle of one", async () => {
    const input = JSON.stringify({ title: `${"a".repeat(119)}🍳`, html: "<p>Eggs for two</p>" });

    const saved = await send({ calls: { tool: "createHtmlPage", pieces: [input.slice(0, -2)] } });

    expect(saved.reply).toMatchObject({ status: "complete", content: "Here it is." });
    expect(saved.title).toBe("a".repeat(119));
    expect(saved.body).toBe("<p>Eggs for two</p>");
  });

  test("when a long document is cut in the middle of one for the model to read", async () => {
    // Every even length ends in half an emoji.
    const input = JSON.stringify({ title: "Eggs", content: `a${"🍳".repeat(30_000)}` });

    const saved = await send({
      asks: ["Write up breakfast", "Is that all?"],
      calls: { tool: "createDocument", pieces: [input] },
    });

    expect(saved.reply).toMatchObject({ status: "complete", content: "Here it is." });
  });

  test.each([
    { what: "arrive in the middle of one", says: ["Here it is! \ud83c", "\udf73 Enjoy."], text: "Here it is! 🍳 Enjoy." },
    { what: "have only half of one", says: ["Here it is!\ud83c Enjoy."], text: "Here it is! Enjoy." },
  ])("when its own words $what", async ({ says, text }) => {
    const saved = await send({ says });

    expect(saved.reply).toMatchObject({ status: "complete", content: text });
    expect(saved.live).toBe(text);
  });
});

describe("the job after a reply still runs", () => {
  test.each([
    { what: "the reply has only half of one", turn: { says: ["Here it is!\ud83c Enjoy."] } },
    { what: "a long message is cut in the middle of one", turn: { asks: [`${"a".repeat(19_999)}🍳 for two`] } },
  ])("when $what", async ({ turn }) => {
    const { bob } = await send(turn);

    const jobs = await bob.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
    expect(jobs.map(({ name }) => name)).toContainEqual(expect.stringContaining("finalizeAssistantTurn"));
  });
});

describe("a chat gets its name, with its emoji whole", () => {
  test("when a long first message is cut in the middle of one", async () => {
    const saved = await send({ asks: [`${"a".repeat(249)}🍳 for two`] });

    expect(saved.reply).toMatchObject({ status: "complete", content: "Here it is." });
    expect(saved.chat).toBe("Breakfast");
  });

  test("when the model's name for it is cut in the middle of one", async () => {
    const saved = await send({ names: `${"a".repeat(58)}🍳🍳` });

    expect(saved.chat).toBe(`${"a".repeat(58)}…`);
  });

  test("when it's named again and a long message is cut in the middle of one", async () => {
    const { bob, threadId } = await send({ asks: [`${"a".repeat(598)}🍳 for two`] });
    await bob.run((ctx) => ctx.db.patch(threadId, { title: "Untitled" }));

    await bob.mutation(api.threads.regenerateTitle, { threadId });
    await bob.finishAllScheduledFunctions(() => vi.advanceTimersByTime(20));

    expect((await bob.run((ctx) => ctx.db.get(threadId)))?.title).toBe("Breakfast");
  });
});

describe("a search still finds a message", () => {
  test("when both ends of what it shows are cut in the middle of one", async () => {
    const before = "b".repeat(33);
    const after = "b".repeat(93);
    const { bob, threadId } = await send({ asks: [`${"b".repeat(60)}🍳${before} compressor ${after}🍳 and more after it`] });

    const found = await bob.query(api.historySearch.deepSearch, { query: "compressor" });

    expect(found).toEqual([{ threadId, excerpt: `…${before} compressor ${after}…` }]);
  });
});
