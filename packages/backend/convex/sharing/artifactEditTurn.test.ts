/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import {
  createDocumentBody,
  createHtmlBody,
  readDocumentBody,
  readHtmlBody,
} from "../artifactContent";
import schema from "../schema";

/* Whole replies that use the edit tools, from the message being sent to the
   finished reply, with a fake OpenRouter playing the model. An edit reaches
   this chat's documents and visuals; one that names another chat's comes
   back as not found, and the reply still finishes. */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const ANN = { subject: "ann", issuer: ISSUER, tokenIdentifier: `${ISSUER}|ann` };
// Fake, split so the secret scan doesn't read it as a real key.
const DEPLOYMENT_KEY = "sk-or-" + "test-deployment";
const CHAT_COMPLETIONS = "https://openrouter.ai/api/v1/chat/completions";

function setup() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  return t;
}
type T = ReturnType<typeof setup>;

async function seatAnn(t: T) {
  await t.run(async (ctx) => {
    const now = Date.now();
    const workspaceId = await ctx.db.insert("workspaces", {
      name: "Acme HVAC",
      ownerUserId: "ann",
      createdAt: now,
      kind: "company",
    });
    await ctx.db.insert("memberships", {
      workspaceId,
      userId: "ann",
      email: "ann@acme.test",
      role: "owner",
      status: "active",
      createdAt: now,
      updatedAt: now,
    });
  });
}

async function addChat(t: T, text: string) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const threadId = await ctx.db.insert("threads", {
      userId: "ann",
      title: "Walk-in cooler",
      createdAt: now,
      updatedAt: now,
    });
    const documentId = await ctx.db.insert("documents", {
      threadId,
      userId: "ann",
      title: "Plan",
      contentId: await createDocumentBody(ctx, text),
      hasContent: true,
      status: "complete",
      updatedAt: now,
    });
    const htmlId = await ctx.db.insert("htmlArtifacts", {
      threadId,
      userId: "ann",
      kind: "full",
      title: "Dashboard",
      contentId: await createHtmlBody(ctx, `<p>${text}</p>`),
      hasContent: true,
      status: "complete",
      updatedAt: now,
    });
    return { threadId, documentId, htmlId };
  });
}
type Chat = Awaited<ReturnType<typeof addChat>>;

const documentText = (t: T, documentId: Id<"documents">) =>
  t.run(async (ctx) => readDocumentBody(ctx, (await ctx.db.get(documentId))!));
const visualText = (t: T, htmlId: Id<"htmlArtifacts">) =>
  t.run(async (ctx) => readHtmlBody(ctx, (await ctx.db.get(htmlId))!));

const chunkBase = { id: "gen-1", object: "chat.completion.chunk", created: 1, model: "test/model" };
const usage = { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 };

/** One streamed model step, ending for `finish`. */
function modelStep(deltas: unknown[], finish: "tool_calls" | "stop"): Response {
  const chunks = [
    ...deltas.map((delta) => ({ ...chunkBase, choices: [{ index: 0, delta, finish_reason: null }] })),
    { ...chunkBase, choices: [{ index: 0, delta: {}, finish_reason: finish }], usage },
  ];
  const body = `${chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("")}data: [DONE]\n\n`;
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

const callTool = (name: string, input: unknown) =>
  modelStep(
    [
      {
        role: "assistant",
        tool_calls: [{ index: 0, id: `call_${name}`, type: "function", function: { name, arguments: "" } }],
      },
      { tool_calls: [{ index: 0, function: { arguments: JSON.stringify(input) } }] },
    ],
    "tool_calls",
  );
const say = (content: string) => modelStep([{ role: "assistant", content }], "stop");

type ModelRequest = { stream?: boolean; messages: { role: string; content: unknown }[] };

/** What the last tool call returned, as the model reads it. */
function lastToolResult(request: ModelRequest) {
  const content = request.messages.filter((message) => message.role === "tool").at(-1)?.content;
  return JSON.parse(String(content)) as Record<string, unknown>;
}

/** Send a message and let the reply finish, answering each model step in turn. */
async function reply(t: T, threadId: Id<"threads">, steps: ((request: ModelRequest) => Response)[]) {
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
  // Move past the instant the rows were seeded: convex-test dates a send made
  // in that same instant 1 ms ahead, and the clock stands still from here on.
  vi.advanceTimersByTime(1);
  await t.withIdentity(ANN).mutation(api.messages.sendUserMessage, { threadId, content: "Say gasket, not seal." });
  await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(0));
  const message = await t.run(async (ctx) =>
    (
      await ctx.db
        .query("messages")
        .withIndex("by_thread_created_at", (q) => q.eq("threadId", threadId))
        .collect()
    )
      .filter((row) => row.role === "assistant")
      .at(-1),
  );
  return { requests, message };
}

const BEFORE = "Check the door seal. Then call the landlord.";
const AFTER = "Check the door gasket. Then call the landlord.";
const edits = [{ find: "door seal", replace: "door gasket" }];

const KINDS = [
  {
    kind: "document",
    edit: (chat: Chat) => callTool("editDocument", { documentId: chat.documentId, edits }),
    read: (t: T, chat: Chat) => documentText(t, chat.documentId),
    card: (chat: Chat) => ({ kind: "document", op: "edit", documentId: chat.documentId }),
    wrap: (text: string) => text,
  },
  {
    kind: "visual",
    edit: (chat: Chat) => callTool("editHtml", { htmlId: chat.htmlId, edits }),
    read: (t: T, chat: Chat) => visualText(t, chat.htmlId),
    card: (chat: Chat) => ({ kind: "html", op: "edit", mode: "full", htmlId: chat.htmlId }),
    wrap: (text: string) => `<p>${text}</p>`,
  },
];

// Load the turn's module graph once, outside any timer pump (the reason is in
// membership/streamedRevocation.test.ts).
beforeAll(async () => {
  const entries = ["/convex/messages.ts", "/convex/inference.ts", "/convex/membership/turnAccess.ts"];
  await Promise.all(entries.map((path) => modules[path]!()));
}, 120_000);

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("FES_ACCESS_MODE", "invite_only");
  vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", "user_david");
  vi.stubEnv("OPENROUTER_API_KEY", DEPLOYMENT_KEY);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe.each(KINDS)("a reply that edits a $kind", ({ edit, read, card, wrap }) => {
  test("changes the one in its own chat and shows a card for it", async () => {
    const t = setup();
    await seatAnn(t);
    const here = await addChat(t, BEFORE);

    const { requests, message } = await reply(t, here.threadId, [() => edit(here), () => say("Done.")]);

    expect(lastToolResult(requests[1]!)).toEqual({ applied: 1, ok: true });
    expect(await read(t, here)).toBe(wrap(AFTER));
    expect(message).toMatchObject({ status: "complete", content: "Done." });
    expect(message?.phases).toEqual([expect.objectContaining({ ...card(here), ok: true, editCount: 1 })]);
    expect(message?.phases?.some((phase) => "pending" in phase && phase.pending)).toBe(false);
  });

  test("leaves another chat's alone, and the model is told it isn't in this chat", async () => {
    const t = setup();
    await seatAnn(t);
    const here = await addChat(t, "Something else.");
    const there = await addChat(t, BEFORE);

    const { requests, message } = await reply(t, here.threadId, [
      () => edit(there),
      () => say("I can't find that in this chat."),
    ]);

    expect(lastToolResult(requests[1]!)).toEqual({
      applied: 0,
      ok: false,
      failed: [{ find: "", reason: expect.stringContaining("not found in this chat") }],
      currentContent: "",
    });
    expect(JSON.stringify(requests)).not.toContain("call the landlord");
    expect(await read(t, there)).toBe(wrap(BEFORE));
    expect(message).toMatchObject({ status: "complete", content: "I can't find that in this chat." });
    expect(message?.phases ?? []).toEqual([]);
  });
});

test("a document written earlier in the same reply can be edited", async () => {
  const t = setup();
  await seatAnn(t);
  const { threadId } = await addChat(t, "Something else.");

  const { requests, message } = await reply(t, threadId, [
    () => callTool("createDocument", { title: "Cooler plan", content: BEFORE }),
    (request) => callTool("editDocument", { documentId: lastToolResult(request).documentId, edits }),
    () => say("Done."),
  ]);

  expect(lastToolResult(requests[2]!)).toEqual({ applied: 1, ok: true });
  const documentId = lastToolResult(requests[1]!).documentId as Id<"documents">;
  expect(await documentText(t, documentId)).toBe(AFTER);
  expect(message).toMatchObject({ status: "complete", content: "Done." });
});
