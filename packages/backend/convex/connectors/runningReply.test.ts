/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { encryptSecret } from "../inference/crypto";
import schema from "../schema";

/* A person removes, disconnects or switches off one of their own servers while
   a reply is running. The reply asks that server nothing more. */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const BOB = { subject: "bob", issuer: ISSUER, tokenIdentifier: `${ISSUER}|bob` };
const DEPLOYMENT_KEY = "sk-or-" + "test-deployment";
const CHAT_COMPLETIONS = "https://openrouter.ai/api/v1/chat/completions";
const MCP_URL = "https://mcp.example.com/mcp";

function setup() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  return t;
}
type T = ReturnType<typeof setup>;

async function seed(t: T) {
  const accessTokenCipher = await encryptSecret("bobs-access-token");
  return await t.run(async (ctx) => {
    const now = Date.now();
    const workspaceId = await ctx.db.insert("workspaces", {
      name: "Acme HVAC",
      ownerUserId: "bob",
      createdAt: now,
      kind: "company",
    });
    const seat = await ctx.db.insert("memberships", {
      workspaceId,
      userId: "bob",
      email: "bob@acme.test",
      role: "owner",
      status: "active",
      createdAt: now,
      updatedAt: now,
    });
    const server = await ctx.db.insert("mcpServers", {
      userId: "bob",
      name: "Tracker",
      url: MCP_URL,
      enabled: true,
      authMode: "oauth",
      headers: [],
      oauth: {
        clientId: "client-1",
        authorizationEndpoint: "https://auth.example.com/authorize",
        tokenEndpoint: "https://auth.example.com/token",
        accessTokenCipher,
        expiresAt: now + 60 * 60 * 1000,
        connected: true,
      },
      createdAt: 1,
      updatedAt: 1,
    });
    return { seat, server };
  });
}

const chunkBase = { id: "gen-1", object: "chat.completion.chunk", created: 1, model: "test/model" };
const sse = (chunks: object[]) =>
  new Response(`${chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("")}data: [DONE]\n\n`, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
const usage = { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 };

const askForTools = () =>
  sse([
    {
      ...chunkBase,
      choices: [
        {
          index: 0,
          delta: {
            role: "assistant",
            tool_calls: [
              {
                index: 0,
                id: "call_1",
                type: "function",
                function: { name: "mcp_list_tools", arguments: '{"integration":"Tracker"}' },
              },
            ],
          },
          finish_reason: null,
        },
      ],
    },
    { ...chunkBase, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage },
  ]);
const sayDone = () =>
  sse([
    { ...chunkBase, choices: [{ index: 0, delta: { role: "assistant", content: "Done." }, finish_reason: null }] },
    { ...chunkBase, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage },
  ]);

type Ids = { seat: Id<"memberships">; server: Id<"mcpServers"> };

/** Runs one reply; `midway` happens while the model's first step is in flight.
 *  A question that names the server has its tools read before that. */
async function reply(midway: (t: T, ids: Ids) => Promise<unknown>, content = "which orders are open?") {
  const t = setup();
  const ids = await seed(t);
  const toServer: { method: string; authorization: string | null }[] = [];
  let steps = 0;
  let sentBefore = 0;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const body = JSON.parse(String(init?.body ?? "{}")) as { stream?: boolean; method?: string; id?: number };
    if (url === CHAT_COMPLETIONS && body.stream === true) {
      steps += 1;
      if (steps > 1) return sayDone();
      sentBefore = toServer.length;
      await midway(t, ids);
      return askForTools();
    }
    if (url === MCP_URL) {
      toServer.push({
        method: String(body.method),
        authorization: new Headers(init?.headers).get("authorization"),
      });
      const answer = (result: unknown) => Response.json({ jsonrpc: "2.0", id: body.id, result });
      if (body.method === "initialize") return answer({});
      if (body.method === "tools/list") return answer({ tools: [{ name: "list_orders" }] });
      return new Response(null, { status: 202 });
    }
    return new Response("not expected", { status: 400 });
  });
  await t.withIdentity(BOB).mutation(api.messages.sendUserMessage, { content });
  await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(0));
  const last = await t.run(async (ctx) =>
    (await ctx.db.query("messages").collect()).filter((m) => m.role === "assistant").at(-1),
  );
  return { toServer, sentAfter: toServer.slice(sentBefore), steps, status: last?.status, phases: last?.phases ?? [] };
}

beforeAll(async () => {
  const entries = ["/convex/messages.ts", "/convex/inference.ts", "/convex/membership/turnAccess.ts"];
  await Promise.all(entries.map((path) => modules[path]!()));
}, 120_000);
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("FES_ACCESS_MODE", "invite_only");
  vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", "user_david");
  vi.stubEnv("OPENROUTER_API_KEY", DEPLOYMENT_KEY);
  vi.stubEnv("MCP_ENCRYPTION_KEY", btoa(String.fromCharCode(...new Uint8Array(32).fill(7))));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("a server changed while a reply is running", () => {
  test("nothing changed, so the server is asked with its owner's token", async () => {
    const run = await reply(async () => {});
    expect(run.status).toBe("complete");
    expect(run.steps).toBe(2);
    expect(run.toServer.map((r) => r.method)).toContain("tools/list");
    expect(run.toServer.every((r) => r.authorization === "Bearer bobs-access-token")).toBe(true);
  });

  test("the person's seat ended, so nothing is sent", async () => {
    const run = await reply((t, { seat }) => t.run((ctx) => ctx.db.patch(seat, { status: "removed" })));
    expect(run.toServer).toEqual([]);
  });

  test("removed", async () => {
    const run = await reply((t, { server }) =>
      t.withIdentity(BOB).mutation(api.mcpServers.removeServer, { id: server }),
    );
    expect(run.toServer).toEqual([]);
  });

  test("disconnected", async () => {
    const run = await reply((t, { server }) =>
      t.withIdentity(BOB).mutation(api.mcpOAuthFlow.disconnectOAuth, { id: server }),
    );
    expect(run.toServer).toEqual([]);
  });

  test("switched off", async () => {
    const run = await reply((t, { server }) =>
      t.withIdentity(BOB).mutation(api.mcpServers.setServerEnabled, { id: server, enabled: false }),
    );
    expect(run.toServer).toEqual([]);
  });

  test.each<[string, (t: T, ids: Ids) => Promise<unknown>]>([
    ["the person's seat ended", (t, { seat }) => t.run((ctx) => ctx.db.patch(seat, { status: "removed" }))],
    ["removed", (t, { server }) => t.withIdentity(BOB).mutation(api.mcpServers.removeServer, { id: server })],
    ["disconnected", (t, { server }) => t.withIdentity(BOB).mutation(api.mcpOAuthFlow.disconnectOAuth, { id: server })],
    ["switched off", (t, { server }) =>
      t.withIdentity(BOB).mutation(api.mcpServers.setServerEnabled, { id: server, enabled: false })],
  ])("%s, after the question named it: nothing more is sent", async (_label, change) => {
    const run = await reply(change, "what can Tracker do?");
    expect(run.toServer.map((r) => r.method)).toContain("tools/list");
    expect(run.sentAfter).toEqual([]);
  });
});
