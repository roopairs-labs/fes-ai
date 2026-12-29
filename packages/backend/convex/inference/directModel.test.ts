import { generateText, stepCountIs, tool } from "ai";
import { expect, test, vi } from "vitest";
import { z } from "zod";

import { directModelFor } from "./directNames";
import { buildReplyModel } from "./modelRoute";

const apiKey = "made-up-key";

test.each([
  ["openai/gpt-5.4-nano", "openai", "gpt-5.4-nano"],
  ["openai/gpt-5.2-chat", "openai", "gpt-5.2-chat-latest"],
  ["openai/o3", "openai", "o3"],
  ["anthropic/claude-fable-5", "anthropic", "claude-fable-5"],
  ["anthropic/claude-opus-4.6", "anthropic", "claude-opus-4-6"],
  ["anthropic/claude-sonnet-4", "anthropic", "claude-sonnet-4-0"],
])("%s is asked at its maker", (slug, provider, modelId) => {
  expect(directModelFor(slug)).toEqual({ provider, modelId });
});

test.each([
  "Auto",
  "openrouter/auto",
  "x-ai/grok-4.5",
  "openai/gpt-oss-120b",
  "openai/gpt-oss-120b:free",
  "openai/gpt-image-2",
  "openai/gpt-4o-search-preview",
  "anthropic/claude-3.5-haiku",
  "anthropic/claude-opus-4.6-fast",
  "anthropic/claude-opus-4.6:beta",
  "evil/openai/gpt-5.4",
])("%s stays with OpenRouter", (slug) => {
  expect(directModelFor(slug)).toBeNull();
});

const ANSWERS = {
  openai: {
    id: "resp_1", object: "response", created_at: 1, status: "completed", model: "m",
    output: [{
      type: "message", id: "msg_1", role: "assistant", status: "completed",
      content: [{ type: "output_text", text: "Check the fan.", annotations: [] }],
    }],
    usage: { input_tokens: 10, output_tokens: 5 },
  },
  anthropic: {
    id: "msg_1", type: "message", role: "assistant", model: "m",
    content: [{ type: "text", text: "Check the fan." }],
    stop_reason: "end_turn", stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 5 },
  },
};

async function ask(slug: string, { reasoning = true, thinking = false, repair = false } = {}) {
  const model = directModelFor(slug)!;
  const sent: { url: string; headers: Headers; body: Record<string, unknown> }[] = [];
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    sent.push({
      url: request.url,
      headers: request.headers,
      body: (await request.json()) as Record<string, unknown>,
    });
    return Response.json(ANSWERS[model.provider]);
  });
  const reply = buildReplyModel({
    route: { kind: "key", model, apiKey },
    modelKey: "Auto",
    modelOverride: { slug, capabilities: { reasoning } },
    thinking,
    fetch: fetch as unknown as typeof globalThis.fetch,
  });
  const result = await generateText({
    model: reply.model,
    providerOptions: repair ? reply.repair.providerOptions?.() : reply.providerOptions,
    ...(repair ? { maxOutputTokens: 500 } : {}),
    system: "You fix kitchens.",
    messages: [{
      role: "user",
      content: [
        { type: "text", text: "What broke? \ud83d" },
        { type: "file", mediaType: "image/png", data: new URL("https://files.example.test/photo") },
      ],
    }],
    tools: { look: tool({ description: "Look", inputSchema: z.object({ part: z.string() }) }) },
    stopWhen: stepCountIs(1),
  });
  expect(sent).toHaveLength(1);
  return { result, reply, ...sent[0]! };
}

test("OpenAI gets its own key, keeps nothing, and runs one tool at a time", async () => {
  const { url, headers, body, result, reply } = await ask("openai/gpt-5.4");
  expect(url).toBe("https://api.openai.com/v1/responses");
  expect(headers.get("authorization")).toBe(`Bearer ${apiKey}`);
  expect(body).toMatchObject({ model: "gpt-5.4", store: false, parallel_tool_calls: false });
  expect(body.reasoning).toBeUndefined();
  expect(result.text).toBe("Check the fan.");
  expect(reply.replayMessages).toBeUndefined();
});

test("Anthropic gets its own key and runs one tool at a time", async () => {
  const { url, headers, body, result } = await ask("anthropic/claude-opus-4.6");
  expect(url).toBe("https://api.anthropic.com/v1/messages");
  expect(headers.get("x-api-key")).toBe(apiKey);
  expect(headers.get("authorization")).toBeNull();
  expect(body).toMatchObject({
    model: "claude-opus-4-6",
    tool_choice: { type: "auto", disable_parallel_tool_use: true },
  });
  expect(body.thinking).toBeUndefined();
  expect(result.text).toBe("Check the fan.");
});

test.each(["openai/gpt-5.4", "anthropic/claude-opus-4.6"])(
  "%s gets a picture as its address and whole characters",
  async (slug) => {
    const { body } = await ask(slug);
    const sent = JSON.stringify(body);
    expect(sent).toContain("https://files.example.test/photo");
    expect(sent).not.toContain("\\ud83d");
  },
);

test("thinking asks each maker the way its model takes it", async () => {
  const thinking = true;
  expect((await ask("openai/gpt-5.4", { thinking })).body.reasoning).toEqual({ effort: "medium" });
  expect((await ask("openai/gpt-9", { thinking })).body).toMatchObject({
    reasoning: { effort: "medium" },
    include: ["reasoning.encrypted_content"],
  });
  expect((await ask("anthropic/claude-haiku-4.5", { thinking })).body.thinking).toEqual({
    type: "enabled",
    budget_tokens: 8_000,
  });
  expect((await ask("anthropic/claude-fable-5", { thinking })).body).toMatchObject({
    thinking: { type: "adaptive", display: "summarized" },
    output_config: { effort: "medium" },
  });
});

test.each(["openai/gpt-4o", "anthropic/claude-opus-9"])(
  "%s is never asked to think when it can't",
  async (slug) => {
    const { body } = await ask(slug, { reasoning: false, thinking: true });
    expect(body.reasoning).toBeUndefined();
    expect(body.thinking).toBeUndefined();
  },
);

test("a Claude model the package doesn't know still has room for a long reply", async () => {
  expect((await ask("anthropic/claude-opus-9")).body.max_tokens).toBe(56_000);
  expect((await ask("anthropic/claude-opus-9", { repair: true })).body.max_tokens).toBe(500);
});

test("a repair spends little on thinking", async () => {
  expect((await ask("openai/gpt-5.4", { thinking: true, repair: true })).body.reasoning).toEqual({ effort: "low" });
  expect((await ask("anthropic/claude-fable-5", { thinking: true, repair: true })).body.thinking).toBeUndefined();
});
