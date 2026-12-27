/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { readDocumentBody, readHtmlBody } from "../artifactContent";
import schema from "../schema";

/* Whole replies in a chat with more documents or pages than the prompt has
   room for. The record of earlier replies names each one, but shortening the
   chat drops that record, and then nothing told the model the oldest was there.
   A fake OpenRouter plays the model and only uses an id it was sent. */

const modules = import.meta.glob("/convex/**/*.ts");
const BOB = { subject: "bob", tokenIdentifier: "test|bob" };
const CHAT_COMPLETIONS = "https://openrouter.ai/api/v1/chat/completions";
const TITLES = ["Cooler plan", "Fryer plan", "Ice machine plan"];

// Waits use real time, and a busy CI machine can take seconds to load the backend.
vi.setConfig({ testTimeout: 60_000 });
const eventually = (check: () => unknown) => vi.waitFor(check, { timeout: 10_000 });

function setup() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  return t;
}
type T = ReturnType<typeof setup>;

type ModelRequest = { stream?: boolean; messages: { role: string; content: string | { text?: string }[] }[] };
type Step = (request: ModelRequest) => Response;

const chunkBase = { id: "gen-1", object: "chat.completion.chunk", created: 1, model: "test/model" };
const usage = { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30, cost: 0 };

function streamed(delta: unknown, finish: "tool_calls" | "stop"): Response {
  const chunks = [
    { ...chunkBase, choices: [{ index: 0, delta, finish_reason: null }] },
    { ...chunkBase, choices: [{ index: 0, delta: {}, finish_reason: finish }], usage },
  ];
  const body = `${chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("")}data: [DONE]\n\n`;
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}
const say = (content: string) => streamed({ role: "assistant", content }, "stop");
const callTool = (name: string, input: unknown) =>
  streamed(
    {
      role: "assistant",
      tool_calls: [
        { index: 0, id: `call_${crypto.randomUUID()}`, type: "function", function: { name, arguments: JSON.stringify(input) } },
      ],
    },
    "tool_calls",
  );

const textOf = (content: ModelRequest["messages"][number]["content"]) =>
  typeof content === "string" ? content : content.map(({ text }) => text ?? "").join("\n");
/** Everything the model was sent, as one text. */
const sentText = (request: ModelRequest) => request.messages.map(({ content }) => textOf(content)).join("\n");
const lastToolResult = (request: ModelRequest) =>
  JSON.parse(textOf(request.messages.filter(({ role }) => role === "tool").at(-1)!.content)) as Record<string, unknown>;

/** Sends a message and waits for the reply. The model takes one step per request. */
async function reply(t: T, threadId: Id<"threads"> | undefined, content: string, steps: Step[]) {
  const requests: ModelRequest[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = JSON.parse(String(init?.body ?? "{}")) as ModelRequest;
    const step = steps[requests.length];
    if (String(input) !== CHAT_COMPLETIONS || request.stream !== true || !step) {
      return new Response("not expected", { status: 400 });
    }
    requests.push(request);
    return step(request);
  });
  vi.advanceTimersByTime(1);
  const sent = await t.withIdentity(BOB).mutation(api.messages.sendUserMessage, { ...(threadId ? { threadId } : {}), content });
  await eventually(async () => {
    const answer = await t.run((ctx) => ctx.db.get(sent.assistantId as Id<"messages">));
    expect(answer?.status).toBe("complete");
  });
  return { threadId: sent.threadId as Id<"threads">, requests };
}

/** Shortens the chat, the way "Compact context" does. */
async function shorten(t: T, threadId: Id<"threads">) {
  vi.stubGlobal("fetch", async () =>
    Response.json({
      ...chunkBase,
      object: "chat.completion",
      choices: [{ index: 0, message: { role: "assistant", content: "They asked for three plans." }, finish_reason: "stop" }],
      usage,
    }),
  );
  await t.withIdentity(BOB).action(api.compaction.compactThread, { threadId });
  await eventually(async () => {
    expect((await t.run((ctx) => ctx.db.get(threadId)))?.compactionStatus).toBe("ready");
  });
}

const KINDS = [
  {
    kind: "document",
    body: `Check the door seal. ${"Clean the coil. ".repeat(2_000)}`,
    create: (title: string, body: string) => callTool("createDocument", { title, content: body }),
    edit: (id: string, find: string) => callTool("editDocument", { documentId: id, edits: [{ find, replace: "door gasket" }] }),
    read: (t: T, title: string) =>
      t.run(async (ctx) => readDocumentBody(ctx, (await ctx.db.query("documents").collect()).find((row) => row.title === title)!)),
  },
  {
    kind: "page",
    body: `<p>Check the door seal.</p>${"<p>Clean the coil.</p>".repeat(2_000)}`,
    create: (title: string, body: string) => callTool("createHtmlPage", { title, html: body }),
    edit: (id: string, find: string) => callTool("editHtml", { htmlId: id, edits: [{ find, replace: "door gasket" }] }),
    read: (t: T, title: string) =>
      t.run(async (ctx) => readHtmlBody(ctx, (await ctx.db.query("htmlArtifacts").collect()).find((row) => row.title === title)!)),
  },
];

// Load the turn's module graph once, outside any timer pump (the reason is in
// membership/streamedRevocation.test.ts).
beforeAll(async () => {
  const entries = ["/convex/messages.ts", "/convex/inference.ts", "/convex/compaction.ts"];
  await Promise.all(entries.map((path) => modules[path]!()));
}, 120_000);

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("FES_ACCESS_MODE", "public");
  // Fake, split so the secret scan doesn't read it as a real key.
  vi.stubEnv("OPENROUTER_API_KEY", "sk-or-" + "test-deployment");
  for (const method of ["log", "warn", "error"] as const) vi.spyOn(console, method).mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe.each(KINDS)("a $kind the prompt has no room for", ({ body, create, edit, read }) => {
  test("can still be opened and changed once the chat was shortened", async () => {
    const t = setup();
    let threadId: Id<"threads"> | undefined;
    for (const title of TITLES) {
      const made = await reply(t, threadId, `Write the ${title}.`, [() => create(title, `${title}. ${body}`), () => say("Here it is.")]);
      threadId = made.threadId;
    }
    await shorten(t, threadId!);

    let id: string | undefined;
    const { requests } = await reply(t, threadId, "In the cooler plan, say gasket, not seal.", [
      (request) => {
        id = /"Cooler plan" \([^)]*\bid: ([^,)]+)/.exec(sentText(request))?.[1];
        return id ? edit(id, "text it has not seen") : say("I don't see a cooler plan.");
      },
      (request) => {
        const text = String(lastToolResult(request).currentContent);
        return text.includes("door seal") ? edit(id!, "door seal") : say("I can't read it.");
      },
      () => say("Done."),
    ]);

    expect(sentText(requests[0]!)).not.toContain("Cooler plan. ");
    expect(id).toBeDefined();
    expect(requests).toHaveLength(3);
    expect(lastToolResult(requests[2]!)).toEqual({ applied: 1, ok: true });
    expect(await read(t, "Cooler plan")).toBe(`Cooler plan. ${body}`.replace("door seal", "door gasket"));
  });
});
