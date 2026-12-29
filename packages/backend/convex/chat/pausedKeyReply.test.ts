/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { as, keysOf, stubKeyEnv } from "../modelKeys/ownKeys.fixtures";
import schema from "../schema";

/* A reply already running on someone's saved key, turned off under it. */

const modules = import.meta.glob("/convex/**/*.ts");
const BOB = "bob";
const MODEL = "openai/gpt-5.4";

/** OpenAI asking for a tool, so the reply needs a second request. */
function asksForATool() {
  const response = { id: "resp_1", created_at: 1, model: "m", status: "completed" };
  const item = {
    type: "function_call", id: "item", call_id: "call_1", name: "calculate",
    arguments: JSON.stringify({ expression: "38 + 4" }), status: "completed",
  };
  const events = [
    { type: "response.created", response },
    { type: "response.output_item.added", output_index: 0, item: { ...item, status: "in_progress" } },
    { type: "response.output_item.done", output_index: 0, item },
    { type: "response.completed", response: { ...response, usage: { input_tokens: 20, output_tokens: 10 } } },
  ];
  return new Response(events.map((data) => `event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`).join(""), {
    headers: { "content-type": "text/event-stream" },
  });
}

beforeAll(async () => {
  const entries = ["/convex/messages.ts", "/convex/inference.ts", "/convex/membership/turnAccess.ts"];
  await Promise.all(entries.map((path) => modules[path]!()));
}, 120_000);

beforeEach(() => {
  vi.useFakeTimers();
  stubKeyEnv();
  vi.stubEnv("OPENROUTER_API_KEY", "sk-or-" + "test-shared");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

test("a reply running on a saved key asks nothing more once the key is paused", async () => {
  const t = convexTest(schema, modules);
  streaming.register(t);
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const { host, pathname } = new URL(String(input));
    if (pathname === "/v1/models") return Response.json({ data: [] });
    if (!String(init?.body ?? "").includes('"stream":true')) {
      return Response.json({ error: { message: "No." } }, { status: 400 });
    }
    asked.push(host);
    await as(t, BOB).mutation(api.modelKeys.manage.setPaused, { provider: "openai", paused: true });
    return asksForATool();
  });
  await t.run((ctx) =>
    ctx.db.insert("models", {
      slug: MODEL, displayName: MODEL, company: "Maker", modelName: MODEL, enabled: true, createdAt: 0, updatedAt: 0,
      capabilities: { reasoning: true, tools: true, vision: true, files: true, audio: false, imageOutput: false, contextLength: 200_000 },
    }),
  );
  await keysOf(t, BOB, "openai").save();

  const { assistantId } = await as(t, BOB).mutation(api.messages.sendUserMessage, {
    content: "why is the walk-in warm",
    options: { model: MODEL, thinking: false, search: false },
  });
  await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(20));
  const reply = await t.run((ctx) => ctx.db.get(assistantId as Id<"messages">));

  expect(asked).toEqual(["api.openai.com"]);
  expect(reply).toMatchObject({ status: "error", content: "__MODEL_KEY__:key_paused:openai" });
});
