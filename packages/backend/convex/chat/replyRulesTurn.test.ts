/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import { EMERGENCY_SAFETY_SYSTEM_INSTRUCTION } from "../prompts";
import schema from "../schema";

/* The reply rules where the model reads them. A signed-in user's message
   runs the real turn against a fake OpenRouter, and these check the system
   message and tool list that request carried. */

const modules = import.meta.glob("/convex/**/*.ts");
const BOB = { subject: "bob", issuer: "https://test.fes.ai", tokenIdentifier: "https://test.fes.ai|bob" };
const CHAT_COMPLETIONS = "https://openrouter.ai/api/v1/chat/completions";
const REPLY = "What ZIP code is the dishwasher in?";

type ChatRequest = {
  stream?: boolean;
  messages: { role: string; content: string | { text?: string }[] }[];
  tools?: { function: { name: string; description?: string } }[];
};

function streamedReply(text: string): Response {
  const base = { id: "gen-1", object: "chat.completion.chunk", created: 1, model: "test/model" };
  const chunks = [
    { ...base, choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }] },
    {
      ...base,
      choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    },
  ];
  const body = `${chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("")}data: [DONE]\n\n`;
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

/** Send one message as a signed-in user and return what the provider was sent. */
async function sendAndCapture(message: { content: string; agentId?: string }) {
  const requests: ChatRequest[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as ChatRequest;
    if (String(input) !== CHAT_COMPLETIONS || body.stream !== true) {
      return new Response("not expected", { status: 400 });
    }
    requests.push(body);
    return streamedReply(REPLY);
  });

  const t = convexTest(schema, modules);
  streaming.register(t);
  const bob = t.withIdentity(BOB);
  await bob.mutation(api.userContext.report, { timeZone: "America/Chicago", locale: "en-US" });
  await bob.mutation(api.messages.sendUserMessage, message);
  await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(0));

  const reply = await t.run(async (ctx) =>
    (await ctx.db.query("messages").collect()).filter((row) => row.role === "assistant").at(-1),
  );
  expect(requests).toHaveLength(1);
  const [{ messages, tools }] = requests as [ChatRequest];
  const system = messages.find(({ role }) => role === "system")!.content;
  return {
    reply: reply?.content,
    system: typeof system === "string" ? system : system.map(({ text }) => text ?? "").join(""),
    tools: tools ?? [],
  };
}

// Load the turn's module graph once, before the fake clock starts.
beforeAll(async () => {
  await Promise.all(["/convex/messages.ts", "/convex/inference.ts"].map((path) => modules[path]!()));
}, 120_000);

beforeEach(() => {
  vi.useFakeTimers();
  // Fake, split so the secret scan doesn't read it as a real key.
  vi.stubEnv("OPENROUTER_API_KEY", "sk-or-" + "test-deployment");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

test("a repair question with no ZIP: the model is told to ask for one, and how to shape the reply", async () => {
  const { reply, system, tools } = await sendAndCapture({ content: "who repairs Hobart dishwashers?" });

  expect(reply).toBe(REPLY);
  expect(system).toContain("America/Chicago");
  expect(system).toMatch(/ask for the ZIP or city/);
  expect(system).not.toMatch(/never ask the user for their location/);
  expect(system).toMatch(/pick the best 1 to 3/);
  expect(system).toMatch(/under 150 words/);
  expect(tools.find((tool) => tool.function.name === "askUserQuestion")?.function.description).toMatch(
    /^Ask the user a question/,
  );
});

const toolNames = (tools: NonNullable<ChatRequest["tools"]>) => tools.map((tool) => tool.function.name);
const LINK_QUESTION = "What is the newest rule for walk-in cooler doors? https://example.com/rules";

test("no search key: no web tools, and nothing that points to them", async () => {
  vi.stubEnv("EXA_API_KEY", "");
  const { system, tools } = await sendAndCapture({ content: LINK_QUESTION });

  expect(toolNames(tools)).not.toContain("fetchUrl");
  expect(toolNames(tools)).not.toContain("answerQuestion");
  expect(system).toMatch(/can't search the web or open links/i);
  expect(system).not.toMatch(/fetchUrl|answerQuestion|enabling search/);
});

test("a search key, with search switched off: links open, and search can be turned on", async () => {
  vi.stubEnv("EXA_API_KEY", "exa-" + "test-key");
  const { system, tools } = await sendAndCapture({ content: LINK_QUESTION });

  expect(toolNames(tools)).toContain("fetchUrl");
  expect(toolNames(tools)).not.toContain("answerQuestion");
  expect(system).toContain("suggest enabling search");
  expect(system).toContain("`fetchUrl`");
});

test("Equipment Help: the emergency rules open the prompt and the agent's own text agrees with them", async () => {
  const { reply, system } = await sendAndCapture({
    content: "the fryer smells like gas",
    agentId: "starter:equipment-help",
  });

  expect(reply).toBe(REPLY);
  expect(system.startsWith(EMERGENCY_SAFETY_SYSTEM_INSTRUCTION)).toBe(true);
  const agentText = system.slice(system.indexOf("<active_agent>"));
  expect(agentText).toMatch(/gas smell[^.]*follow the emergency safety rules above word for word/);
  expect(agentText).not.toMatch(/gas valve position|make it safe/);
});
