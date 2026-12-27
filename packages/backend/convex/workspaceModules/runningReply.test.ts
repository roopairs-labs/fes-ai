/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import { createChatApprovalGate } from "../inference/chatApprovalGate";
import { createMcpGatewayTools, MCP_CALL_TOOL_NAME } from "../inference/mcp";
import schema from "../schema";
import type { ModuleKey } from "./registry";

/* An admin turns a module off while a reply is running, and the reply then
   asks to act. No card goes up and nothing is sent, and what the model reads
   says who can turn it back on, so it can tell the member. The gate and the
   gateway are the real ones; only the app they call is made up. */

const modules = import.meta.glob("/convex/**/*.ts");

const recipe = {
  name: "Walk-in Watch", instructions: "Ask before acting.", tools: { builtin: [], integrations: ["Work Orders"] },
  skills: [], permissions: { mode: "ask_before_actions" as const }, trigger: { kind: "chat" as const },
};

let sent: string[] = [];

beforeEach(() => {
  // Keeps the reply each send schedules from running.
  vi.useFakeTimers();
  vi.stubEnv("FES_ACCESS_MODE", "invite_only");
  sent = [];
  vi.stubGlobal("fetch", async (_input: RequestInfo | URL, init?: RequestInit) => {
    const { id, method } = JSON.parse(String(init?.body ?? "{}")) as { id?: number; method: string };
    sent.push(method);
    const answer = (result: unknown) => Response.json({ jsonrpc: "2.0", id, result });
    if (method === "initialize") return answer({});
    if (method === "tools/list") return answer({ tools: [{ name: "create_work_order", inputSchema: { type: "object" } }] });
    return new Response(null, { status: 202 });
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

/** Alice's reply is running. `asks` has it call her connected app, the way
 *  inference/stream.ts would, and answers what the model reads. */
async function running({ asAgent }: { asAgent: boolean }) {
  const t = convexTest(schema, modules);
  streaming.register(t);
  const as = (subject: string) =>
    t.withIdentity({ subject, issuer: "https://test.fes.ai", tokenIdentifier: `https://test.fes.ai|${subject}` });
  const now = Date.now();
  const { acme, seat } = await t.run(async (ctx) => {
    const acme = await ctx.db.insert("workspaces", { name: "Acme", ownerUserId: "olivia", createdAt: now });
    const join = (userId: string, role: "owner" | "member") =>
      ctx.db.insert("memberships", {
        workspaceId: acme, userId, email: `${userId}@acme.test`, role, status: "active", createdAt: now, updatedAt: now,
      });
    await join("olivia", "owner");
    await ctx.db.insert("mcpServers", {
      userId: "alice", name: "Work Orders", url: "https://orders.example.com/mcp", enabled: true, headers: [],
      createdAt: now, updatedAt: now,
    });
    return { acme, seat: await join("alice", "member") };
  });
  const agent = asAgent ? await as("alice").mutation(api.agents.createAgent, recipe) : undefined;
  const threadId = await t.run((ctx) =>
    ctx.db.insert("threads", { userId: "alice", title: "Cooler", createdAt: now, updatedAt: now, ...(agent ? { agentId: agent } : {}) }),
  );
  const { streamId } = await as("alice").mutation(api.messages.sendUserMessage, { threadId, content: "Open a work order." });
  const turn = await t.query(internal.inference.getRequestForStream, { streamId, userId: "alice" });
  const blocked: string[] = [];
  const asks = async () => {
    const noop = async () => {};
    const { tools } = createMcpGatewayTools({
      resolveServers: async () =>
        turn.mcpServers.map(({ id, revision, name, url }) => ({ id, revision, name, url, headers: [] })),
      onToolsListed: noop,
      onToolsListResult: noop,
      onToolResult: noop,
      authorize: createChatApprovalGate({
        runMutation: ((mutation: never, ...args: never[]) =>
          (t.mutation as unknown as (...a: never[]) => Promise<unknown>)(mutation, ...args)) as never,
        userId: "alice",
        turn,
        contentOffset: () => 0,
        onAccessDenied: () => {
          throw new Error("she still has her seat");
        },
        onApprovalRequested: () => {},
        onBlocked: async (_action, reason) => void blocked.push(reason),
      }),
    });
    const call = tools[MCP_CALL_TOOL_NAME].execute as (input: object, options: object) => Promise<string>;
    return await call(
      { integration: "Work Orders", tool: "create_work_order", arguments: '{"site":"Main St"}' },
      { toolCallId: "call_1" },
    );
  };
  const turnOff = (module: ModuleKey) =>
    as("olivia").mutation(api.workspaceModules.setMember, {
      expectedWorkspaceId: acme, expectedActorUserId: "olivia",
      targetMembershipId: seat, targetUserId: "alice", module, enabled: false,
    });
  const cards = () => t.run(async (ctx) => (await ctx.db.query("agentApprovals").collect()).length);
  return { t, as, asks, turnOff, cards, blocked, threadId, agent };
}

describe.each([
  { module: "agents" as const, name: "Agents", asAgent: true },
  { module: "integrations" as const, name: "Integrations", asAgent: true },
  { module: "integrations" as const, name: "Integrations", asAgent: false },
])("$name turned off while a reply is running (as an agent: $asAgent)", ({ module, name, asAgent }) => {
  test("it asks as usual until then", async () => {
    const { asks, cards, blocked } = await running({ asAgent });
    expect(await asks()).toContain("An approval card is on their screen now.");
    expect(await cards()).toBe(1);
    expect(blocked).toEqual([]);
  });

  test("no card goes up, nothing is sent, and the model reads who can turn it on", async () => {
    const { asks, turnOff, cards, blocked } = await running({ asAgent });
    await turnOff(module);
    const read = await asks();
    expect(read).toContain(
      `Tell the user this reason: Your access to ${name} is turned off in this workspace. Ask a workspace admin to turn it on.`,
    );
    expect(read).not.toMatch(/Uncaught|Error|\.ts/);
    expect(await cards()).toBe(0);
    expect(sent).not.toContain("tools/call");
    expect(blocked).toEqual(["Blocked: not allowed right now"]);
  });
});

describe("the other reasons a running reply can't ask read as plainly", () => {
  test("its agent was deleted", async () => {
    const { as, asks, cards, agent } = await running({ asAgent: true });
    await as("alice").mutation(api.agents.removeAgent, { id: agent! });
    expect(await asks()).toMatch(/Tell the user this reason: [A-Z][^\n]*\.$/);
    expect(await cards()).toBe(0);
  });

  test("its chat was locked", async () => {
    const { t, asks, cards, threadId } = await running({ asAgent: false });
    const lock = { version: 1, salt: "salt", iterations: 1, passwordWrapped: "a.b", recoveryWrapped: "a.b" };
    await t.run((ctx) => ctx.db.patch(threadId, { lock }));
    expect(await asks()).toContain("Tell the user this reason: This chat is locked.");
    expect(await cards()).toBe(0);
  });
});
