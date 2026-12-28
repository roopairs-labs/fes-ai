/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import schema from "../schema";
import type { BuiltinToolGrant } from "./spec";

/* A model can call a tool its agent wasn't given: the system prompt describes
   most of them in every chat. The AI SDK refuses that call, so the chat must
   not save or show anything for it either. Sending a message starts the real
   reply (runAssistantTurn), and a stand-in model makes the call. Nothing
   leaves the test: fetch is replaced. */

const modules = import.meta.glob("/convex/**/*.ts");
const pause = () => new Promise((resolve) => setTimeout(resolve, 5));

const alice = {
  subject: "alice",
  issuer: "https://test.fes.ai",
  tokenIdentifier: "https://test.fes.ai|alice",
};

const page = "<!doctype html><html><body><h1>Closing</h1></body></html>";
const calls = {
  createDocument: { title: "Closing", content: "# Closing\n\n- Check the walk-in" },
  createCodeDocument: { title: "Closing", fileName: "closing.csv", language: "csv", content: "task,done" },
  createInlineHtml: { title: "Closing", html: page },
  createHtmlPage: { title: "Closing", html: page },
  createReactArtifact: { title: "Closing", mode: "inline", code: "export default () => <p>Closing</p>;" },
  generateImage: { prompt: "a clean kitchen" },
  createChart: { type: "bar", title: "Closing", data: [] },
};
type Call = keyof typeof calls;

/** The cards in the reply right now. */
let onScreen: () => Promise<object[]>;
/** The cards seen halfway through the call, and once it was answered. */
let seen: object[] = [];
/** What the model was offered, and what its call answered. */
let offered: string[] = [];
let answer = "";

/** A model that writes this one call, then a line of text. */
function modelThatCalls(name: Call) {
  const chunk = (choice: object) =>
    `data: ${JSON.stringify({ id: "gen-1", model: "test/model", choices: [{ index: 0, ...choice }] })}\n\n`;
  const part = (fields: object) =>
    chunk({ delta: { role: "assistant", tool_calls: [{ index: 0, ...fields }] }, finish_reason: null });
  const args = JSON.stringify(calls[name]);
  const half = Math.floor(args.length / 2);
  async function* call() {
    yield part({ id: "call_1", type: "function", function: { name, arguments: "" } });
    yield part({ function: { arguments: args.slice(0, half) } });
    // A card for a tool it does have goes up at once: give that one time.
    for (let looks = offered.includes(name) ? 400 : 20; looks > 0 && seen.length === 0; looks -= 1) {
      await pause();
      seen = await onScreen();
    }
    yield part({ function: { arguments: args.slice(half) } });
    yield chunk({ delta: {}, finish_reason: "tool_calls" });
  }
  async function* text() {
    yield chunk({ delta: { role: "assistant", content: "Here you go." }, finish_reason: null });
    yield chunk({ delta: {}, finish_reason: "stop" });
  }
  let step = 0;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!url.startsWith("https://openrouter.ai/api/v1/chat/completions")) {
      throw new Error(`Unexpected request to ${url}`);
    }
    const body = JSON.parse(String(init?.body)) as {
      tools?: { function: { name: string } }[];
      messages: { role: string; content: unknown }[];
    };
    step += 1;
    if (step === 1) {
      offered = (body.tools ?? []).map((tool) => tool.function.name);
    } else {
      answer = JSON.stringify(body.messages.at(-1)?.content);
      seen = [...seen, ...(await onScreen())];
    }
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      async start(controller) {
        for await (const line of step === 1 ? call() : text()) controller.enqueue(encoder.encode(line));
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
      },
    });
    return new Response(stream, { headers: { "content-type": "text/event-stream" } });
  });
}

beforeEach(() => {
  vi.stubEnv("OPENROUTER_API_KEY", "test-only-placeholder");
  vi.spyOn(console, "error").mockImplementation(() => {});
  seen = [];
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

/** Ask an agent for a checklist, and see what its reply saves and shows. */
async function reply(name: Call, agent: { builtin?: BuiltinToolGrant[]; mayAct?: boolean } = {}) {
  const t = convexTest(schema, modules);
  streaming.register(t);
  const asAlice = t.withIdentity(alice);
  const agentId = await asAlice.mutation(api.agents.createAgent, {
    name: "Night Crew",
    instructions: "Help the night crew.",
    tools: { builtin: agent.builtin ?? [], integrations: [] },
    skills: [],
    permissions: { mode: agent.mayAct ? "ask_before_actions" : "read_only" },
    trigger: { kind: "chat" },
  });
  const threadId = await t.run((ctx) =>
    ctx.db.insert("threads", {
      userId: "alice",
      title: "Closing",
      agentId,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }),
  );
  const message = async () =>
    (await t.run((ctx) =>
      ctx.db
        .query("messages")
        .withIndex("by_thread_role", (q) => q.eq("threadId", threadId).eq("role", "assistant"))
        .unique(),
    ))!;
  onScreen = async () => (await message()).phases ?? [];
  modelThatCalls(name);
  await asAlice.mutation(api.messages.sendUserMessage, {
    threadId,
    content: "Make me a closing checklist.",
  });
  while (["pending", "streaming"].includes((await message()).status ?? "")) await pause();
  const { status, content, phases } = await message();
  return {
    status,
    content,
    seen,
    phases: phases ?? [],
    saved: await t.run(async (ctx) => [
      ...(await ctx.db.query("documents").collect()),
      ...(await ctx.db.query("htmlArtifacts").collect()),
    ]),
  };
}

const nothing = { status: "complete", content: "Here you go.", seen: [], phases: [], saved: [] };

describe("a tool the agent wasn't given", () => {
  test.each(Object.keys(calls) as Call[])("%s saves nothing and shows nothing", async (name) => {
    expect(await reply(name)).toEqual(nothing);
    expect(offered).not.toContain(name);
    expect(answer).toContain("unavailable tool");
  }, 30_000);

  test("the same for an agent that may act", async () => {
    expect(await reply("createDocument", { mayAct: true })).toEqual(nothing);
  });

  test.each(["createDocument", "createCodeDocument"] as const)(
    "a read-only agent with Documents on can't write either: %s",
    async (name) => {
      expect(await reply(name, { builtin: ["documents"] })).toEqual(nothing);
      expect(offered).not.toContain(name);
      expect(answer).toContain("unavailable tool");
    },
  );

  test("Documents doesn't bring pages along", async () => {
    expect(await reply("createHtmlPage", { builtin: ["documents"], mayAct: true })).toEqual(nothing);
  });
});

test("an agent that may act, with Documents on, writes one in its chat, card and all", async () => {
  const { status, phases, saved } = await reply("createDocument", {
    builtin: ["documents"],
    mayAct: true,
  });
  expect(offered).toContain("createDocument");
  const card = { kind: "document", op: "create", documentId: saved[0]?._id };
  expect(seen).toMatchObject([{ ...card, pending: true }, card]);
  expect(phases).toMatchObject([card]);
  expect(saved).toMatchObject([{ title: "Closing", status: "complete" }]);
  expect(status).toBe("complete");
});
