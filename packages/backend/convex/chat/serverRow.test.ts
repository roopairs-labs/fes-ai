/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import { encryptSecret } from "../inference/crypto";
import schema from "../schema";

/* What a reply leaves on the row of a custom MCP server it used. Someone can
   edit the server while the reply is still being written, and how the old
   address or key did says nothing about the new one. */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const BOB = { subject: "bob", issuer: ISSUER, tokenIdentifier: `${ISSUER}|bob` };
const TRACKER = "https://tracker.example.com/mcp";

// Waits use real time, and a busy CI machine can take seconds to load the backend.
vi.setConfig({ testTimeout: 30_000 });

function setup() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  return t.withIdentity(BOB);
}
type T = ReturnType<typeof setup>;

const KEY = { key: "X-Key", value: "a-key" };
const addTracker = (t: T) =>
  t.mutation(api.mcpServers.addServer, { name: "Tracker", url: TRACKER, headers: [KEY] });

/** What the list shows for Bob's server. */
async function shown(t: T) {
  const [{ lastConnectedAt, lastError, needsReauth }] = await t.query(api.mcpServers.listServers, {});
  return { worked: lastConnectedAt !== undefined, lastError, needsReauth };
}
const UNTESTED = { worked: false, lastError: undefined, needsReauth: false };
const WORKED = { ...UNTESTED, worked: true };
const REFUSED = {
  ...UNTESTED,
  lastError: "The server refused your key. Enter it again, or use a new one.",
  needsReauth: true,
};

/** One step of the model's reply: a tool call, or the closing words. */
function modelStep(call?: { name: string; arguments: string }) {
  const delta = call
    ? { role: "assistant", tool_calls: [{ index: 0, id: "call_1", type: "function", function: call }] }
    : { role: "assistant", content: "That's all I know." };
  const events = [
    { index: 0, delta },
    { index: 0, delta: {}, finish_reason: call ? "tool_calls" : "stop" },
  ].map((choice) => {
    const chunk = { id: "gen-1", object: "chat.completion.chunk", created: 1, model: "test/model", choices: [choice] };
    return `data: ${JSON.stringify(chunk)}\n\n`;
  });
  return new Response(`${events.join("")}data: [DONE]\n\n`, {
    headers: { "content-type": "text/event-stream" },
  });
}

/** Bob asks something, and the model lists the server's tools. */
async function ask(t: T, listTools: (id: number) => Response | Promise<Response>) {
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const { stream, messages, id, method } = JSON.parse(String(init?.body ?? "{}"));
    if (String(input) === TRACKER) {
      if (method === "tools/list") return await listTools(id);
      return Response.json({ jsonrpc: "2.0", id, result: {} });
    }
    // The other model requests (a title for the chat) are not what is tested.
    if (!stream) return Response.json({}, { status: 400 });
    if (messages.at(-1).role === "tool") return modelStep();
    return modelStep({ name: "mcp_list_tools", arguments: JSON.stringify({ integration: "Tracker" }) });
  });
  await t.mutation(api.messages.sendUserMessage, { content: "which boiler is due?" });
  await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(20));
}

const works = (id: number) =>
  Response.json({ jsonrpc: "2.0", id, result: { tools: [{ name: "find_assets" }] } });
const refuses = () => new Response("Unauthorized", { status: 401 });

// Load the turn's module graph once, outside any timer pump (see
// membership/deferredAccess.test.ts: a cold load can outlast the pump cap).
beforeAll(async () => {
  const entries = ["/convex/messages.ts", "/convex/inference.ts", "/convex/membership/turnAccess.ts"];
  await Promise.all(entries.map((path) => modules[path]!()));
}, 120_000);

beforeEach(() => {
  vi.useFakeTimers();
  // Fakes, split so the secret scan doesn't read them as real keys.
  vi.stubEnv("OPENROUTER_API_KEY", "sk-or-" + "test-shared");
  vi.stubEnv("MCP_ENCRYPTION_KEY", btoa("k".repeat(32)));
  vi.stubEnv("FES_ACCESS_MODE", "public");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

test.each([
  ["works", works, WORKED],
  ["refuses the key", refuses, REFUSED],
])("the row says so when the server %s", async (_label, listTools, row) => {
  const t = setup();
  await addTracker(t);
  await ask(t, listTools);
  expect(await shown(t)).toEqual(row);
});

test.each([
  ["works", works],
  ["refuses the key", refuses],
])("a new key isn't marked with how the old one did, when that one %s", async (_label, listTools) => {
  const t = setup();
  const id = await addTracker(t);
  await ask(t, async (request) => {
    await t.mutation(api.mcpServers.updateServer, { id, headers: [{ ...KEY, value: "a-new-key" }] });
    return listTools(request);
  });
  expect(await shown(t)).toEqual(UNTESTED);
});

test("a permission the sign-in lacks is kept for the next one", async () => {
  const t = setup();
  const id = await addTracker(t);
  const accessTokenCipher = await encryptSecret("access-1");
  await t.run((ctx) =>
    ctx.db.patch(id, {
      authMode: "oauth",
      headers: [],
      oauth: {
        clientId: "client-1",
        authorizationEndpoint: "https://auth.example.com/authorize",
        tokenEndpoint: "https://auth.example.com/token",
        accessTokenCipher,
        connected: true,
      },
    }),
  );
  const header = 'Bearer error="insufficient_scope", scope="write"';
  await ask(t, () => new Response("Forbidden", { status: 403, headers: { "WWW-Authenticate": header } }));
  expect((await t.run((ctx) => ctx.db.get(id)))?.oauth?.missingScope).toBe("write");
});

test("a new name doesn't matter: it is still the same connection", async () => {
  const t = setup();
  const id = await addTracker(t);
  await ask(t, async (request) => {
    await t.mutation(api.mcpServers.updateServer, { id, name: "Asset tracker" });
    return works(request);
  });
  expect(await shown(t)).toEqual(WORKED);
});
