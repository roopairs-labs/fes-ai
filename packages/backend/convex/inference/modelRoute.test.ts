/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { generateText } from "ai";
import { MockLanguageModelV3 } from "ai/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import { ACCESS_ENDED_NOTICE } from "../membership/guard";
import { captureAiGeneration } from "../posthog";
import schema from "../schema";
import type { PlanModelBuilder } from "./modelRoute";
import { runAssistantTurn } from "./stream";

vi.mock("../posthog", async (importOriginal) => ({
  ...await importOriginal<typeof import("../posthog")>(),
  captureAiGeneration: vi.fn(async () => {}),
}));

const modules = import.meta.glob("/convex/**/*.ts");
const userId = "route-test";
const route = { kind: "plan", provider: "chatgpt" } as const;
const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 5, text: 5, reasoning: undefined },
};
const finishReason = { unified: "stop", raw: "stop" } as const;
const providerMetadata = { openrouter: { usage: { cost: 0.25 } } };
const reply = "Check the fan.";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout"] });
  vi.stubEnv("FES_ACCESS_MODE", "invite_only");
  vi.stubEnv("AUTUMN_SECRET_KEY", "test-billing");
  vi.stubEnv("FES_WORKSPACE_BILLING", "on");
  vi.stubEnv("EXA_API_KEY", "");
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.mocked(captureAiGeneration).mockClear();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function queueTurn(search = false) {
  const t = convexTest(schema, modules);
  streaming.register(t);
  const { seat, threadId } = await t.run(async (ctx) => {
    const workspaceId = await ctx.db.insert("workspaces", { name: "Cooler Co", ownerUserId: "owner", createdAt: 1, kind: "company" });
    const seat = await ctx.db.insert("memberships", {
      workspaceId, userId, email: "member@example.test", role: "member", status: "active", createdAt: 1, updatedAt: 1,
    });
    const threadId = await ctx.db.insert("threads", { userId, title: "Cooler", titleStatus: "ready", createdAt: 1, updatedAt: 1 });
    return { seat, threadId };
  });
  const { streamId, assistantId } = await t.withIdentity({ subject: userId }).mutation(api.messages.sendUserMessage, {
    threadId,
    content: "What should I check on this cooler?",
    options: { model: "Max", thinking: true, search },
  });
  await t.run(async (ctx) => {
    for (const job of await ctx.db.system.query("_scheduled_functions").collect()) {
      if (job.name === "replyJobs:runAssistantTurn") await ctx.scheduler.cancel(job._id);
    }
  });
  return { t, seat, streamId: streamId!, assistantId };
}

function fakeNetwork(paid: boolean) {
  const requests: string[] = [];
  const entitlements: { product_id?: string; feature_id?: string }[] = [];
  const checkKey = vi.fn();
  const env = new Proxy(process.env, {
    get(target, key, receiver) {
      if (key === "OPENROUTER_API_KEY") checkKey();
      return Reflect.get(target, key, receiver);
    },
  });
  vi.stubGlobal("process", new Proxy(process, {
    get: (target, key, receiver) => key === "env" ? env : Reflect.get(target, key, receiver),
  }));
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const { hostname, pathname } = new URL(request.url);
    if (hostname === "api.useautumn.com" && pathname === "/v1/check") {
      const check = await request.json();
      expect(check).not.toHaveProperty("required_balance");
      expect(check).not.toHaveProperty("lock");
      expect(["usage", "ai_cost", "extra_usage", "messages", "search"]).not.toContain(check.feature_id);
      entitlements.push(check);
      return Response.json({ allowed: paid && ["turbo", "can_search"].includes(check.product_id ?? check.feature_id) });
    }
    requests.push(`${hostname}${pathname}`);
    if (hostname === "api.exa.ai" && pathname === "/answer") return Response.json({
      answer: "From the fixture", citations: [{ url: "https://example.test/source" }], costDollars: { total: 0.006 },
    });
    if (hostname === "model.example.test") return Response.json({});
    return new Response("Unexpected request", { status: 400 });
  });
  return { requests, checkKey, entitlements };
}

function fakeModel(beforeRepair?: () => Promise<unknown>) {
  let repairs = 0;
  const buildPlanModel: PlanModelBuilder = ({ fetch }) => new MockLanguageModelV3({
    provider: "test",
    modelId: "test-model",
    doStream: async ({ providerOptions }) => {
      expect(providerOptions?.openrouter).toBeUndefined();
      await fetch("https://model.example.test/stream");
      return {
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: "finish", finishReason, usage, providerMetadata });
            controller.close();
          },
        }),
      };
    },
    doGenerate: async ({ providerOptions }) => {
      expect(providerOptions?.openrouter).toBeUndefined();
      await beforeRepair?.();
      await fetch("https://model.example.test/repair");
      return {
        content: ++repairs === 1 ? [] : [{ type: "text", text: reply }],
        warnings: [], finishReason, usage, providerMetadata,
      };
    },
  });
  return buildPlanModel;
}

test.each([false, true])("a reply and its repairs record tokens but use no allowance (paid: %s)", async (paid) => {
  const warnings = vi.spyOn(console, "warn");
  const { requests, checkKey, entitlements } = fakeNetwork(paid);
  const { t, streamId, assistantId } = await queueTurn();
  await t.action((ctx) => runAssistantTurn(ctx, { streamId, userId }, { route, buildPlanModel: fakeModel() }));
  await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(0));

  expect(checkKey).not.toHaveBeenCalled();
  expect(entitlements).toContainEqual(expect.objectContaining({ product_id: "turbo" }));
  expect(requests).toEqual([
    "model.example.test/stream",
    "model.example.test/repair",
    "model.example.test/repair",
  ]);
  const { message, claims, charges } = await t.run(async (ctx) => ({
    message: await ctx.db.get(assistantId),
    claims: await ctx.db.query("freeMessageClaims").collect(),
    charges: await ctx.db.query("usageCharges").collect(),
  }));
  expect(message).toMatchObject({ content: reply, status: "complete", personalUsageSource: "plan" });
  expect(message?.usageCost ?? 0).toBe(0);
  expect(claims).toEqual([]);
  expect(charges).toEqual([]);
  expect(warnings.mock.calls.map(([event]) => event)).not.toContain("assistant_turn_billed_nothing");
  expect(captureAiGeneration).toHaveBeenCalledWith(expect.objectContaining({
    model: "test-model",
    inputTokens: 30,
    outputTokens: 15,
    totalCostUsd: 0,
    properties: expect.objectContaining({ source: "plan" }),
  }));
});

test("the next request is stopped if a member is removed mid-turn", async () => {
  const { requests, checkKey } = fakeNetwork(false);
  const { t, seat, streamId, assistantId } = await queueTurn();
  const buildPlanModel = fakeModel(() => t.run((ctx) => ctx.db.patch(seat, { status: "removed" })));
  await t.action((ctx) => runAssistantTurn(ctx, { streamId, userId }, { route, buildPlanModel }));
  expect(await t.run((ctx) => ctx.db.get(assistantId))).toMatchObject({ content: ACCESS_ENDED_NOTICE });
  expect(checkKey).not.toHaveBeenCalled();
  expect(requests).toEqual(["model.example.test/stream"]);
});

test("paid Exa search completes on an own plan without reading or debiting a balance", async () => {
  vi.stubEnv("EXA_API_KEY", "fixture-only");
  vi.stubEnv("FES_GATE_SEARCH", "on");
  const { requests, entitlements } = fakeNetwork(true);
  const { t, streamId, assistantId } = await queueTurn(true);
  let steps = 0;
  const buildPlanModel: PlanModelBuilder = () => new MockLanguageModelV3({
    doStream: async () => {
      const first = ++steps === 1;
      return {
        stream: new ReadableStream({
          start(controller) {
            if (first) {
              controller.enqueue({
                type: "tool-call", toolCallId: "search-on-own-plan",
                toolName: "answerQuestion", input: '{"query":"Find the fixture source"}',
              });
            } else {
              controller.enqueue({ type: "text-start", id: "answer" });
              controller.enqueue({ type: "text-delta", id: "answer", delta: reply });
              controller.enqueue({ type: "text-end", id: "answer" });
            }
            controller.enqueue({ type: "finish", finishReason: first ? { unified: "tool-calls", raw: "tool_calls" } : finishReason, usage, providerMetadata });
            controller.close();
          },
        }),
      };
    },
  });
  await t.action((ctx) => runAssistantTurn(ctx, { streamId, userId }, { route, buildPlanModel }));
  await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(0));
  expect(entitlements).toContainEqual(expect.objectContaining({ feature_id: "can_search" }));
  expect(requests).toEqual(["api.exa.ai/answer"]);
  expect(await t.run((ctx) => ctx.db.get(assistantId))).toMatchObject({ content: reply, status: "complete" });
  expect(await t.run((ctx) => ctx.db.query("usageCharges").collect())).toEqual([]);
});

test("a route without a model builder fails with a typed error", async () => {
  const { buildReplyModel, PlanModelUnavailableError } = await import("./modelRoute");
  const { requests, checkKey } = fakeNetwork(false);
  expect(() => buildReplyModel({
    route, modelKey: "Auto", modelOverride: null, thinking: false, fetch: globalThis.fetch,
  })).toThrow(PlanModelUnavailableError);
  expect(checkKey).not.toHaveBeenCalled();
  expect(requests).toEqual([]);
});

test("the plan model receives whole characters in its prompt", async () => {
  const { buildReplyModel } = await import("./modelRoute");
  const doGenerate = vi.fn<MockLanguageModelV3["doGenerate"]>(async () => ({
    content: [{ type: "text", text: reply }],
    warnings: [], finishReason, usage,
  }));
  const { model } = buildReplyModel({
    route,
    modelKey: "Auto",
    modelOverride: null,
    thinking: false,
    fetch: globalThis.fetch,
    buildPlanModel: () => new MockLanguageModelV3({ doGenerate }),
  });

  await generateText({ model, prompt: "Check the fan 🔧\ud83d." });
  expect(doGenerate.mock.calls[0]?.[0].prompt).toMatchObject([
    { role: "user", content: [{ type: "text", text: "Check the fan 🔧." }] },
  ]);
});
