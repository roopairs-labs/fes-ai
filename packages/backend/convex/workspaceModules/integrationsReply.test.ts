/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { mcpServerRevision } from "../agentKit/binding";
import { PLAIN_CHAT_APPROVAL_KEY } from "../agentKit/policy";
import { INTEGRATION_SUGGEST_SYSTEM_INSTRUCTION, INTEGRATIONS_OFF_SYSTEM_INSTRUCTION } from "../prompts";
import schema from "../schema";
import { turnedOffText } from "../workspaceModules";
import { ALL_MODULES } from "./registry";

/* What the model is told and handed when a member with a connected app sends a
   message. The real turn runs against a fake OpenRouter. */

const modules = import.meta.glob("/convex/**/*.ts");
const CHAT_COMPLETIONS = "https://openrouter.ai/api/v1/chat/completions";
const APP_TOOLS = ["mcp_list_tools", "mcp_call_tool", "read_app_answer", "suggestIntegrations"];

type Content = string | { text?: string }[];
type ChatRequest = {
  stream?: boolean;
  messages: { role: string; content: Content }[];
  tools?: { function: { name: string } }[];
};

function streamedReply(): Response {
  const base = { id: "gen-1", object: "chat.completion.chunk", created: 1, model: "test/model" };
  const chunks = [
    { ...base, choices: [{ index: 0, delta: { role: "assistant", content: "Done." }, finish_reason: null }] },
    { ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
  ];
  const body = `${chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("")}data: [DONE]\n\n`;
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

const words = (content: Content) =>
  typeof content === "string" ? content : content.map(({ text }) => text ?? "").join("");

/** Bob, a member with a connected app, writes to a chat. With `cardUp`, that
 *  chat asked to use the app before, and the card still waits for his answer.
 *  Answers what the model was sent. */
async function ask(integrations: boolean, { content, cardUp = false }: { content: string; cardUp?: boolean }) {
  const requests: ChatRequest[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as ChatRequest;
    if (String(input) !== CHAT_COMPLETIONS || !body.stream) return new Response("not expected", { status: 400 });
    requests.push(body);
    return streamedReply();
  });
  const t = convexTest(schema, modules);
  streaming.register(t);
  const now = Date.now();
  const { workspaceId, server } = await t.run(async (ctx) => {
    const workspaceId = await ctx.db.insert("workspaces", { name: "Acme", ownerUserId: "olivia", createdAt: now });
    await ctx.db.insert("memberships", {
      workspaceId, userId: "bob", email: "bob@acme.test", role: "member", status: "active", createdAt: now, updatedAt: now,
    });
    const serverId = await ctx.db.insert("mcpServers", {
      userId: "bob", name: "Work Orders", url: "https://orders.example.com/mcp", enabled: true, headers: [],
      createdAt: now, updatedAt: now,
    });
    return { workspaceId, server: (await ctx.db.get(serverId))! };
  });
  let threadId: Id<"threads"> | undefined;
  if (cardUp) {
    const reply = await t.run(async (ctx) => {
      const threadId = await ctx.db.insert("threads", { userId: "bob", title: "Fryer", createdAt: now, updatedAt: now });
      const assistantId = await ctx.db.insert("messages", {
        threadId, userId: "bob", role: "assistant", content: "Approve it on the card.", createdAt: now, updatedAt: now,
        status: "complete", phases: [{ kind: "mcp", pending: true, contentOffset: 0 }],
      });
      return { threadId, assistantId };
    });
    threadId = reply.threadId;
    await t.mutation(internal.agentApprovals.requestApproval, {
      ...reply, userId: "bob", agentKey: PLAIN_CHAT_APPROVAL_KEY, integration: "Work Orders", serverId: server._id,
      serverRevision: await mcpServerRevision(server), tool: "create_work_order", arguments: '{"site":"Main St"}',
    });
  }
  await t.run((ctx) =>
    ctx.db.insert("workspaceModules", {
      workspaceId, userId: "bob", ...ALL_MODULES, integrations, updatedBy: "olivia", updatedAt: now,
    }),
  );
  const bob = t.withIdentity({ subject: "bob", issuer: "https://test.fes.ai", tokenIdentifier: "https://test.fes.ai|bob" });
  await bob.mutation(api.messages.sendUserMessage, { content, ...(threadId ? { threadId } : {}) });
  // Every write above moves the test clock on, so the reply can be due 1 ms from now.
  await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(1));

  expect(requests).toHaveLength(1);
  const [{ messages, tools = [] }] = requests as [ChatRequest];
  const names = tools.map((tool) => tool.function.name);
  return {
    system: words(messages.find(({ role }) => role === "system")!.content),
    chat: messages.filter(({ role }) => role !== "system").map((message) => words(message.content)).join("\n"),
    appTools: APP_TOOLS.filter((name) => names.includes(name)),
    otherTools: names.filter((name) => !APP_TOOLS.includes(name)),
  };
}

// Load the turn's module graph once, before the fake clock starts.
beforeAll(async () => {
  await Promise.all(["/convex/messages.ts", "/convex/inference.ts"].map((path) => modules[path]!()));
}, 120_000);
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("FES_ACCESS_MODE", "invite_only");
  // Fake, split so the secret scan doesn't read it as a real key.
  vi.stubEnv("OPENROUTER_API_KEY", "sk-or-" + "test-deployment");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

test("with Integrations off, the model isn't told about their apps, can't use one or suggest one, and knows why", async () => {
  const content = "Open a work order for the Main St fryer.";
  const on = await ask(true, { content });
  expect(on.appTools).toEqual(APP_TOOLS);
  expect(on.system).toContain("Work Orders");
  expect(on.system).toContain(INTEGRATION_SUGGEST_SYSTEM_INSTRUCTION);
  expect(on.system).not.toContain(INTEGRATIONS_OFF_SYSTEM_INSTRUCTION);

  const off = await ask(false, { content });
  expect(off.appTools).toEqual([]);
  expect(off.system).not.toContain("Work Orders");
  expect(off.system).not.toContain(INTEGRATION_SUGGEST_SYSTEM_INSTRUCTION);
  expect(off.system).toContain(INTEGRATIONS_OFF_SYSTEM_INSTRUCTION);
  // Nothing else goes with them.
  expect(off.otherTools).toEqual(on.otherTools);
});

test("someone who types yes to a card that was already up hears that Integrations is off", async () => {
  const yes = { content: "Yes, go ahead.", cardUp: true };
  const on = await ask(true, yes);
  expect(on.appTools).toEqual(APP_TOOLS);
  expect(on.system).not.toContain(INTEGRATIONS_OFF_SYSTEM_INSTRUCTION);

  const off = await ask(false, yes);
  expect(off.appTools).toEqual([]);
  expect(off.system).toContain(INTEGRATIONS_OFF_SYSTEM_INSTRUCTION);
  // It knows which action he means, that it didn't run, and why.
  expect(off.chat).toMatch(/"create_work_order" on Work Orders .* it did not run,/);
  expect(off.chat).toContain(turnedOffText("integrations"));
  expect(off.chat).toContain("Yes, go ahead.");
});
