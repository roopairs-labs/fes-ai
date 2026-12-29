/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import schema from "../schema";

const modules = import.meta.glob("/convex/**/*.ts");
const userId = "request-test";
const encryptedReasoning = { type: "reasoning.encrypted", data: "fixture", index: 0 };
const toolCall = {
  index: 0,
  id: "call-1",
  type: "function",
  function: { name: "calculate", arguments: '{"expression":"1+2"}' },
};

function completion(delta: object, finishReason: string) {
  const chunks = [
    { choices: [{ index: 0, delta: { role: "assistant", ...delta }, finish_reason: null }] },
    {
      choices: [{ index: 0, delta: {}, finish_reason: finishReason }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, cost: 0.01 },
    },
  ];
  const body = chunks.map((chunk) => `data: ${JSON.stringify({ id: "gen-1", model: "test/model", ...chunk })}\n\n`).join("");
  return new Response(`${body}data: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout"] });
  vi.stubEnv("FES_ACCESS_MODE", "public");
  vi.stubEnv("OPENROUTER_API_KEY", "test-deployment");
  vi.stubEnv("AUTUMN_SECRET_KEY", "test-billing");
  vi.stubEnv("EXA_API_KEY", "");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

type WireRequest = {
  model: string;
  usage?: { include: boolean };
  reasoning?: { enabled?: boolean; effort?: string; exclude?: boolean };
  parallel_tool_calls?: boolean;
  messages: {
    role: string;
    content: unknown;
    reasoning_details?: unknown[];
  }[];
};

async function requestsFor(
  kind: "normal" | "tool" | "picture",
  model: string,
  { canReason = true }: { canReason?: boolean } = {},
) {
  const requests: WireRequest[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const { hostname, pathname } = new URL(request.url);
    if (hostname === "api.useautumn.com") {
      if (pathname === "/v1/track") return Response.json({ id: "event", code: "event_received" });
      return Response.json({
        id: userId,
        products: [{ id: "turbo", status: "active" }],
        features: { usage: { balance: 5 } },
      });
    }
    if (hostname !== "openrouter.ai" || pathname !== "/api/v1/chat/completions") {
      throw new Error(`Unexpected request to ${hostname}${pathname}`);
    }
    requests.push(await request.json() as WireRequest);
    if (kind === "tool" && requests.length === 1) {
      return completion({
        tool_calls: [toolCall],
        reasoning_details: [encryptedReasoning],
      }, "tool_calls");
    }
    return completion({ content: "Check the fan." }, "stop");
  });

  const t = convexTest(schema, modules);
  streaming.register(t);
  const { threadId, storageId, imageUrl } = await t.run(async (ctx) => {
    if (!canReason) {
      await ctx.db.insert("models", {
        slug: model, displayName: "Test model", company: "Test", modelName: "Test model",
        enabled: true,
        capabilities: { vision: true, files: false, audio: false, reasoning: false, tools: true, imageOutput: false, contextLength: 32_000 },
        createdAt: 1, updatedAt: 1,
      });
    }
    const threadId = await ctx.db.insert("threads", {
      userId, title: "Cooler", titleStatus: "ready", createdAt: 1, updatedAt: 1,
    });
    if (kind !== "picture") return { threadId };
    const storageId = await ctx.storage.store(new Blob(["image fixture"], { type: "image/png" }));
    await ctx.db.insert("uploads", { storageId, userId, claimedAt: Date.now() });
    return { threadId, storageId, imageUrl: await ctx.storage.getUrl(storageId) };
  });

  const { assistantId } = await t.withIdentity({ subject: userId }).mutation(api.messages.sendUserMessage, {
    threadId,
    content: kind === "tool" ? "What is 1+2?" : "What should I check on this cooler?",
    options: { model, thinking: kind === "tool" || !canReason, search: false },
    ...(storageId ? { attachments: [{ id: "photo", name: "cooler.png", type: "image/png", size: 13, storageId }] } : {}),
  });
  await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(1));
  expect(await t.run((ctx) => ctx.db.get(assistantId))).toMatchObject({ status: "complete", content: "Check the fan." });
  return { requests, imageUrl };
}

function replyOptions(model: string, reasoning: WireRequest["reasoning"]) {
  return { model, reasoning, usage: { include: true }, parallel_tool_calls: false };
}

test("a normal reply requests usage and turns reasoning and parallel tool calls off", async () => {
  const { requests } = await requestsFor("normal", "Basic");
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject(replyOptions("moonshotai/kimi-k2.6", { enabled: false }));
});

test("a model without reasoning support gets no reasoning settings", async () => {
  const { requests } = await requestsFor("normal", "test/no-reasoning", { canReason: false });
  expect(requests).toHaveLength(1);
  expect(requests[0]?.model).toBe("test/no-reasoning");
  expect(requests[0]).not.toHaveProperty("reasoning");
});

test.each([
  ["Auto", "openrouter/auto", false],
  ["Basic", "moonshotai/kimi-k2.6", true],
] as const)("%s requests reasoning but only a pinned model gets encrypted reasoning back", async (tier, model, pinned) => {
  const { requests } = await requestsFor("tool", tier);
  expect(requests).toHaveLength(2);
  for (const request of requests) {
    expect(request).toMatchObject(replyOptions(model, { enabled: true, effort: "medium" }));
  }
  const messages = requests[1]!.messages;
  expect(messages.some(({ role }) => role === "tool")).toBe(true);
  const assistant = messages.find(({ role }) => role === "assistant");
  expect(assistant).toBeDefined();
  if (pinned) expect(assistant?.reasoning_details).toEqual([encryptedReasoning]);
  else expect(assistant).not.toHaveProperty("reasoning_details");
});

test("an attached picture is passed as its storage URL, not downloaded", async () => {
  const { requests, imageUrl } = await requestsFor("picture", "Auto");
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject(replyOptions("openrouter/auto", { exclude: true }));
  expect(imageUrl).toMatch(/^https:\/\/some-deployment\.convex\.cloud\/api\/storage\//);
  expect(requests[0]!.messages.find(({ role }) => role === "user")?.content).toContainEqual({
    type: "image_url",
    image_url: { url: imageUrl },
  });
});
