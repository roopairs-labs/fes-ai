/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import schema from "../schema";

const modules = import.meta.glob("/convex/**/*.ts");
const userId = "request-test";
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
  vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
  vi.setSystemTime(new Date("2026-01-15T14:00:00.000Z"));
  vi.stubEnv("TZ", "UTC");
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

async function requestsFor(kind: "normal" | "tool" | "picture") {
  const requests: string[] = [];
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
    requests.push(await request.text());
    if (kind === "tool" && requests.length === 1) {
      return completion({
        tool_calls: [toolCall],
        reasoning_details: [{ type: "reasoning.encrypted", data: "fixture", index: 0 }],
      }, "tool_calls");
    }
    return completion({ content: "Check the fan." }, "stop");
  });

  const t = convexTest(schema, modules);
  streaming.register(t);
  const { threadId, storageId } = await t.run(async (ctx) => {
    const threadId = await ctx.db.insert("threads", {
      userId, title: "Cooler", titleStatus: "ready", createdAt: 1, updatedAt: 1,
    });
    if (kind !== "picture") return { threadId };
    const storageId = await ctx.storage.store(new Blob(["image fixture"], { type: "image/png" }));
    await ctx.db.insert("uploads", { storageId, userId, claimedAt: Date.now() });
    return { threadId, storageId };
  });

  const { assistantId } = await t.withIdentity({ subject: userId }).mutation(api.messages.sendUserMessage, {
    threadId,
    content: kind === "tool" ? "What is 1+2?" : "What should I check on this cooler?",
    options: { model: kind === "normal" ? "Fast" : "Auto", thinking: kind === "tool", search: false },
    ...(storageId ? { attachments: [{ id: "photo", name: "cooler.png", type: "image/png", size: 13, storageId }] } : {}),
  });
  await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(1));
  expect(await t.run((ctx) => ctx.db.get(assistantId))).toMatchObject({ status: "complete", content: "Check the fan." });
  if (kind === "picture") {
    expect(requests[0]).toContain('"image_url":{"url":"https://some-deployment.convex.cloud/api/storage/');
  }
  return requests;
}

async function fingerprints(kind: Parameters<typeof requestsFor>[0]) {
  return await Promise.all((await requestsFor(kind)).map(async (body) => {
    const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body));
    return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
  }));
}

test("the OpenRouter request for a normal reply is unchanged", async () => {
  expect(await fingerprints("normal")).toMatchInlineSnapshot(`
    [
      "b721ade90ac6d7952dfc0ac52ff760a1317bd9cc8d7879ae68683ad6889b480c",
    ]
  `);
});

test("the OpenRouter requests for a tool and its follow-up are unchanged", async () => {
  expect(await fingerprints("tool")).toMatchInlineSnapshot(`
    [
      "38d72e82d5051b635221d960b22f87547ac98f75387867ab48d5d46b1f78ac7a",
      "41c8c7cde805ca81e590fe10f9918c1038c497a115c9af39036e92fbb819b9f1",
    ]
  `);
});

test("the OpenRouter request for a reply with a picture is unchanged", async () => {
  expect(await fingerprints("picture")).toMatchInlineSnapshot(`
    [
      "b23ffa75d2d6f7308e3f504059675a60dc2a57ac8d8f6b7abf0cd6cf2dd89f1b",
    ]
  `);
});
