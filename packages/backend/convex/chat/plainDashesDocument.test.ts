/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { MutationCtx } from "../_generated/server";
import { createDocumentBody, readDocumentBody } from "../artifactContent";
import { MODEL_IDS } from "../inference/billing";
import schema from "../schema";

/* Documents a model writes with em dashes anyway. A fake OpenRouter streams the
   tool call in pieces, through the real turn code. A document never shows one,
   and a code file is kept as written. */

const modules = import.meta.glob("/convex/**/*.ts");
const BOB = { subject: "bob", issuer: "https://test.fes.ai", tokenIdentifier: "https://test.fes.ai|bob" };
const CHAT_COMPLETIONS = "https://openrouter.ai/api/v1/chat/completions";

/** Answers the first request with a tool call, cut into `pieces`, and the next with text. */
function fakeOpenRouter(name: string, pieces: string[]) {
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
    const call = (part: object) => chunk({ tool_calls: [{ index: 0, ...part }] }, null);
    const body = request++
      ? [chunk({ content: "It's in the panel." }, null), chunk({}, "stop")]
      : [
          call({ id: "call-1", type: "function", function: { name, arguments: "" } }),
          ...pieces.map((piece) => call({ function: { arguments: piece } })),
          chunk({}, "tool_calls"),
        ];
    return new Response([...body, "data: [DONE]\n\n"].join(""), { status: 200, headers: { "content-type": "text/event-stream" } });
  });
}

function setup() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  return t;
}

beforeEach(() => {
  // Fake, split so the secret scan doesn't read it as a real key.
  vi.stubEnv("OPENROUTER_API_KEY", "sk-or-" + "test-key");
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

/** Asks for a document and returns the one that was saved. */
async function savedDocument() {
  const t = setup();
  await t.withIdentity(BOB).mutation(api.messages.sendUserMessage, { content: "write a closing list for the grill" });
  await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(0));
  return await t.run(async (ctx) => {
    const document = await ctx.db.query("documents").first();
    return document && { title: document.title, status: document.status, text: await readDocumentBody(ctx, document) };
  });
}

test("a document is saved without em dashes, except in its code", async () => {
  fakeOpenRouter("createDocument", [
    '{"title":"Closing list \u2014 grill","content":"Scrape the grill',
    " \u2014",
    ' both sides\u2014then oil it.\\n\\n```\\na \u2014 b\\n```"}',
  ]);
  expect(await savedDocument()).toEqual({
    title: "Closing list - grill",
    status: "complete",
    text: "Scrape the grill - both sides - then oil it.\n\n```\na \u2014 b\n```",
  });
}, 60_000);

test("so is one the model never finished", async () => {
  fakeOpenRouter("createDocument", ['{"title":"Closing list \u2014 grill","content":"Scrape the grill \u2014 both sides', "\u2014th"]);
  expect(await savedDocument()).toEqual({
    title: "Closing list - grill",
    status: "complete",
    text: "Scrape the grill - both sides - th",
  });
}, 60_000);

test.each([
  ["", '"}'],
  [", also when the model never finished it", ""],
])("a code file is kept as written%s", async (_, end) => {
  fakeOpenRouter("createCodeDocument", ['{"title":"Hours \u2014 grill","fileName":"hours.csv","language":"csv","content":"day,hours\\nMon,\u2014' + end]);
  expect(await savedDocument()).toEqual({ title: "Hours - grill", status: "complete", text: "day,hours\nMon,\u2014" });
}, 60_000);

test.each([
  ["markdown", "Open Monday \u2014 Friday. Closed Sunday - all day."],
  ["code", "Open Monday \u2014 Friday. Closed Sunday \u2014 all day."],
] as const)("an edit to a %s file leaves the person's own dashes alone", async (format, expected) => {
  const t = setup();
  const now = Date.now();
  const { documentId, threadId } = await t.run(async (ctx) => {
    const threadId = await ctx.db.insert("threads", { userId: "bob", title: "Hours", titleStatus: "ready", createdAt: now, updatedAt: now });
    const documentId = await ctx.db.insert("documents", {
      userId: "bob",
      threadId,
      title: "Hours",
      contentId: await createDocumentBody(ctx as MutationCtx, "Open Monday \u2014 Friday. Closed Sunday."),
      hasContent: true,
      format,
      status: "complete",
      updatedAt: now,
    });
    return { documentId, threadId };
  });
  await t.mutation(internal.documents.applyDocumentEdits, {
    documentId,
    userId: "bob",
    threadId,
    edits: [{ find: "Closed Sunday.", replace: "Closed Sunday \u2014 all day." }],
  });
  expect(await t.run(async (ctx) => await readDocumentBody(ctx, (await ctx.db.get(documentId))!))).toBe(expected);
});
