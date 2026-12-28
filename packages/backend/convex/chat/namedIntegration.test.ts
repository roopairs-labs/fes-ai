/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { namesIntegration } from "../inference/namedIntegration";
import { askedIntegrationsInstruction } from "../prompts";
import schema from "../schema";

/* Someone who types a connected app's name gets that app, as if they had tagged
   it: its tools are in front of the model from the start. */

const modules = import.meta.glob("/convex/**/*.ts");
const BOB = { subject: "bob", issuer: "https://test.fes.ai", tokenIdentifier: "https://test.fes.ai|bob" };
const SERVERS = [
  { name: "Aside Learn", url: "https://learn.example.com/mcp", tool: "docs_search" },
  { name: "Work Orders", url: "https://orders.example.com/mcp", tool: "find_work_order" },
];

function modelReply() {
  const events = [
    { index: 0, delta: { role: "assistant", content: "Done." } },
    { index: 0, delta: {}, finish_reason: "stop" },
  ].map((choice) => {
    const chunk = { id: "gen-1", object: "chat.completion.chunk", created: 1, model: "test/model", choices: [choice] };
    return `data: ${JSON.stringify(chunk)}\n\n`;
  });
  return new Response(`${events.join("")}data: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
}

type Sent = string | { content: string; tag: string };

/** Bob, with both servers connected, writes these messages in one chat. Returns
 *  what the model was told for the last one, and the servers asked for tools. */
async function send(...chat: Sent[]) {
  let system = "";
  let listed: string[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const { stream, messages, id, method } = JSON.parse(String(init?.body ?? "{}"));
    const server = SERVERS.find(({ url }) => url === String(input));
    if (server) {
      if (method === "tools/list") listed.push(server.name);
      return Response.json({ jsonrpc: "2.0", id, result: method === "tools/list" ? { tools: [{ name: server.tool }] } : {} });
    }
    // The other model requests (a title for the chat) are not what is tested.
    if (!stream) return Response.json({}, { status: 400 });
    system = JSON.stringify(messages.filter(({ role }: { role: string }) => role === "system"));
    return modelReply();
  });
  const t = convexTest(schema, modules);
  streaming.register(t);
  const bob = t.withIdentity(BOB);
  const ids = new Map<string, Id<"mcpServers">>();
  for (const { name, url } of SERVERS) {
    ids.set(name, await bob.mutation(api.mcpServers.addServer, { name, url, headers: [] }));
  }
  let threadId;
  for (const message of chat) {
    const { content, tag } = typeof message === "string" ? { content: message, tag: undefined } : message;
    system = "";
    listed = [];
    const sent: { assistantId: string } = await bob.mutation(api.messages.sendUserMessage, {
      content,
      ...(tag ? { integrations: [{ serverId: ids.get(tag)!, name: tag }] } : {}),
      ...(threadId ? { threadId } : {}),
    });
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(20));
    const reply = await t.run((ctx) => ctx.db.get(ctx.db.normalizeId("messages", sent.assistantId)!));
    expect(reply).toMatchObject({ status: "complete", content: "Done." });
    threadId = reply!.threadId;
  }
  const told = SERVERS.filter(({ tool }) => system.includes(tool)).map(({ name }) => name);
  /** Whether the model was told the last message asks for exactly these. */
  const askedFor = (...names: string[]) =>
    system.includes(JSON.stringify(askedIntegrationsInstruction(names)).slice(1, -1));
  const askedForAny = system.includes("The latest message tags or names");
  return { listed, told, askedFor, askedForAny };
}

// Load the turn's module graph once, before the fake clock starts.
beforeAll(async () => {
  await Promise.all(["/convex/messages.ts", "/convex/inference.ts"].map((path) => modules[path]!()));
}, 120_000);
beforeEach(() => {
  vi.useFakeTimers();
  // Fakes, split so the secret scan doesn't read them as real keys.
  vi.stubEnv("OPENROUTER_API_KEY", "sk-or-" + "test-shared");
  vi.stubEnv("MCP_ENCRYPTION_KEY", btoa("k".repeat(32)));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

test("the app someone names is ready for the model, and no other one", async () => {
  const { listed, told, askedFor } = await send("Use aside learn to search the docs for the Excel XLOOKUP function");
  expect(listed).toEqual(["Aside Learn"]);
  expect(told).toEqual(["Aside Learn"]);
  expect(askedFor("Aside Learn")).toBe(true);
});

test("tagging an app asks for it", async () => {
  const { askedFor } = await send({ content: "How does XLOOKUP work?", tag: "Aside Learn" });
  expect(askedFor("Aside Learn")).toBe(true);
});

test("a tag from earlier keeps the tools ready, and isn't asking again", async () => {
  const { told, askedForAny } = await send(
    { content: "How does XLOOKUP work?", tag: "Aside Learn" },
    "My walk-in cooler is warm, what should I check?",
  );
  expect(told).toEqual(["Aside Learn"]);
  expect(askedForAny).toBe(false);
});

test("naming one app doesn't ask again for another tagged earlier", async () => {
  const { told, askedFor } = await send(
    { content: "Any open jobs?", tag: "Work Orders" },
    "Now ask Aside Learn how XLOOKUP works",
  );
  expect(told).toEqual(["Aside Learn", "Work Orders"]);
  expect(askedFor("Aside Learn")).toBe(true);
});

test("a message that names no app asks none for its tools", async () => {
  const { listed, told, askedForAny } = await send(
    "Ask Aside Learn about XLOOKUP",
    "My walk-in cooler is warm, what should I check?",
  );
  expect(listed).toEqual([]);
  expect(told).toEqual([]);
  expect(askedForAny).toBe(false);
});

describe("which words name an app", () => {
  test.each([
    ["ask Aside Learn how it works", "Aside Learn", true],
    ["ASIDE  LEARN: xlookup?", "Aside Learn", true],
    ["what's in Aside Learn's docs", "Aside Learn", true],
    ["put the learning aside", "Aside Learn", false],
    ["Aside Learning", "Aside Learn", false],
    ["send it with C++ (beta)", "C++ (beta)", true],
    ["my notional budget", "Notion", false],
    ["hello", " ", false],
  ])("%s, for %s: %s", (text, name, named) => {
    expect(namesIntegration(text, name)).toBe(named);
  });
});
