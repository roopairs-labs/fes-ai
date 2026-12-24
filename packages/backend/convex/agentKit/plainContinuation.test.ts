/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { createChatApprovalGate } from "../inference/chatApprovalGate";
import { createMcpGatewayTools, MCP_CALL_TOOL_NAME } from "../inference/mcp";
import schema from "../schema";
import { appendUserTurn } from "../turns";
import { STARTER_AGENTS } from "./starters";

/* Plain-chat approvals end to end, through the production wiring: the turn
   comes from getRequestForStream, the gate from createChatApprovalGate (what
   inference/stream.ts builds), and calls go through the real MCP gateway to
   a fake integration. An approved call is sent in the continuation turn it
   started and in no other turn; switching the chat's agent voids open
   approvals; a chat whose agent was deleted asks as plain FES AI. Nothing
   leaves the test: fetch is replaced. */

const modules = import.meta.glob("/convex/**/*.ts");

const alice = {
  subject: "alice",
  issuer: "https://test.fes.ai",
  tokenIdentifier: "https://test.fes.ai|alice",
};

const MAIL_URL = "https://mail.example.com/mcp";
const ARGS = '{"subject":"Walk-in at 50F","to":"ops@acme.test"}';
const recipe = {
  name: "Walk-in Watch",
  description: "Keeps an eye on the walk-in cooler.",
  instructions: "Help with walk-in cooler problems. Ask before acting.",
  tools: { builtin: [], integrations: ["Gmail"] },
  skills: [],
  permissions: { mode: "ask_before_actions" as const },
  trigger: { kind: "chat" as const },
};

let sent: { name: string; args: unknown }[] = [];

beforeEach(() => {
  // Approving can start the follow-up turn; fake timers keep its scheduled
  // action (the model call) from firing mid-test.
  vi.useFakeTimers();
  sent = [];
  vi.stubGlobal("fetch", async (_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as {
      id?: number;
      method?: string;
      params?: { name?: string; arguments?: unknown };
    };
    const reply = (result: unknown) => Response.json({ jsonrpc: "2.0", id: body.id, result });
    if (body.method === "initialize") return reply({});
    if (body.method === "notifications/initialized") return new Response(null, { status: 202 });
    if (body.method === "tools/list") {
      return reply({ tools: [{ name: "GMAIL_SEND_EMAIL", inputSchema: { type: "object" } }] });
    }
    if (body.method === "tools/call") {
      sent.push({ name: body.params?.name ?? "", args: body.params?.arguments });
      return reply({ content: [{ type: "text", text: "email sent" }] });
    }
    return new Response("not found", { status: 404 });
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function makeTest() {
  return convexTest(schema, modules);
}
type T = ReturnType<typeof makeTest>;

async function setup() {
  const t = makeTest();
  streaming.register(t);
  const ids = await t.run(async (ctx) => {
    const now = Date.now();
    const threadId = await ctx.db.insert("threads", {
      userId: "alice",
      title: "Cooler",
      createdAt: now,
      updatedAt: now,
    });
    const serverId = await ctx.db.insert("mcpServers", {
      userId: "alice",
      name: "Gmail",
      url: MAIL_URL,
      enabled: true,
      createdAt: now,
      updatedAt: now,
    });
    return { threadId, serverId };
  });
  return { t, ...ids };
}

/** A regular user turn, as sending a message starts one. */
async function userTurn(t: T, threadId: Id<"threads">) {
  vi.setSystemTime(Date.now() + 1000);
  return await t.run((ctx) =>
    appendUserTurn(ctx, {
      threadId,
      userId: "alice",
      content: "Email ops that the walk-in is warm.",
      attachments: undefined,
      mentions: undefined,
      skillMentions: undefined,
      options: { thinking: false, search: false, model: "Auto" },
      model: "Auto",
      userName: undefined,
      now: Date.now(),
    }),
  );
}

async function newestAssistant(t: T, threadId: Id<"threads">) {
  const messages = await t.run((ctx) =>
    ctx.db
      .query("messages")
      .withIndex("by_thread_created_at", (q) => q.eq("threadId", threadId))
      .collect(),
  );
  return messages.filter((m) => m.role === "assistant").at(-1)!;
}

/** Run one model call to send the email in the turn behind `streamId`, the
 *  way the stream does: request info, production gate, real gateway. */
async function callInTurn(t: T, streamId: string, times = 1) {
  const info = await t.query(internal.inference.getRequestForStream, {
    streamId: streamId as never,
    userId: "alice",
  });
  const gate = createChatApprovalGate({
    runMutation: ((mutation: never, ...args: never[]) =>
      (t.mutation as unknown as (...a: never[]) => Promise<unknown>)(mutation, ...args)) as never,
    userId: "alice",
    turn: info,
    contentOffset: () => 0,
    onAccessDenied: () => {
      throw new Error("access should not end in these tests");
    },
    onApprovalRequested: () => {},
  });
  const noop = async () => {};
  const { tools } = createMcpGatewayTools({
    resolveServers: async () =>
      info.mcpServers.map((server) => ({
        id: server.id,
        revision: server.revision,
        ...(server.preset ? { preset: server.preset } : {}),
        name: server.name,
        url: server.url,
        headers: [],
      })),
    onToolsListed: noop,
    onToolsListResult: noop,
    onToolResult: noop,
    authorize: gate,
  });
  const execute = tools[MCP_CALL_TOOL_NAME].execute as (
    input: { integration: string; tool: string; arguments?: string },
    options: { toolCallId: string },
  ) => Promise<string>;
  const results: string[] = [];
  for (let i = 0; i < times; i += 1) {
    results.push(
      await execute(
        { integration: "Gmail", tool: "GMAIL_SEND_EMAIL", arguments: ARGS },
        { toolCallId: `call_${i}` },
      ),
    );
  }
  return { info, result: results[0], results };
}

async function settle(t: T, assistantId: Id<"messages">) {
  await t.mutation(internal.inference.setAssistantStatus, { assistantId, status: "complete" });
}

async function approvalsIn(t: T, threadId: Id<"threads">) {
  return await t.run((ctx) =>
    ctx.db
      .query("agentApprovals")
      .withIndex("by_thread_and_status", (q) => q.eq("threadId", threadId))
      .collect(),
  );
}

/** First turn: the model asks to send, a card goes up, the turn settles. */
async function cardRaised(t: T, threadId: Id<"threads">) {
  const first = await userTurn(t, threadId);
  const { info, result } = await callInTurn(t, first.streamId);
  expect(info.agent).toBeNull();
  expect(result).toMatch(/Not run yet/);
  expect(sent).toEqual([]);
  await settle(t, first.assistantId);
  const [row] = await approvalsIn(t, threadId);
  expect(row).toMatchObject({ status: "pending", agentName: "FES AI" });
  return row._id;
}

const decide = (t: T, approvalId: Id<"agentApprovals">, decision: "approved" | "denied") =>
  t.withIdentity(alice).mutation(api.agentApprovals.decideApproval, { approvalId, decision });

describe("plain-chat continuation, production wiring", () => {
  test("Approve sends the exact call in the continuation turn, once", async () => {
    const { t, threadId } = await setup();
    const approvalId = await cardRaised(t, threadId);
    await decide(t, approvalId, "approved");
    const continuation = await newestAssistant(t, threadId);
    const { info, result, results } = await callInTurn(t, continuation.streamId!, 2);
    expect(info.agent).toBeNull();
    expect(info.approvalContinuation).toBe(approvalId);
    expect(info.mcpServers).toHaveLength(1);
    expect(result).toContain("email sent");
    expect(sent).toEqual([{ name: "GMAIL_SEND_EMAIL", args: JSON.parse(ARGS) }]);
    const row = await t.run((ctx) => ctx.db.get(approvalId));
    expect(row).toMatchObject({ status: "used", outcome: "executed" });
    // The same call a second time in that turn needs a new approval.
    expect(results[1]).toMatch(/Not run yet/);
    expect(sent).toHaveLength(1);
    // A later request for that turn (a retry) gets no integrations at all.
    expect((await callInTurn(t, continuation.streamId!)).info.mcpServers).toEqual([]);
  });

  test("Deny sends nothing and starts no turn", async () => {
    const { t, threadId } = await setup();
    const approvalId = await cardRaised(t, threadId);
    const before = await newestAssistant(t, threadId);
    await decide(t, approvalId, "denied");
    expect((await newestAssistant(t, threadId))._id).toBe(before._id);
    expect(sent).toEqual([]);
  });

  test("an approval runs only in its own continuation turn, never in a later one", async () => {
    const { t, threadId } = await setup();
    const approvalId = await cardRaised(t, threadId);
    await decide(t, approvalId, "approved");
    // The continuation settles without making the call (say the model
    // answered in words), then the user sends a new message.
    await settle(t, (await newestAssistant(t, threadId))._id);
    const later = await userTurn(t, threadId);
    const { info, result } = await callInTurn(t, later.streamId);
    expect(info.approvalContinuation).toBeUndefined();
    expect(result).toMatch(/Not run yet/);
    expect(sent).toEqual([]);
    expect((await t.run((ctx) => ctx.db.get(approvalId)))?.status).toBe("approved");
  });

  test("switching plain to agent to plain voids an unused approval and its continuation", async () => {
    const { t, threadId } = await setup();
    const approvalId = await cardRaised(t, threadId);
    // Something is generating, so the continuation waits in the queue.
    const busy = await userTurn(t, threadId);
    await decide(t, approvalId, "approved");
    const asAlice = t.withIdentity(alice);
    await asAlice.mutation(api.agents.setThreadAgent, {
      threadId,
      agentKey: STARTER_AGENTS[0].key,
    });
    await asAlice.mutation(api.agents.setThreadAgent, { threadId, agentKey: null });
    const row = await t.run((ctx) => ctx.db.get(approvalId));
    expect(row?.status).toBe("revoked");
    expect(row?.continuation).toBeUndefined();
    const card = (await t.run((ctx) => ctx.db.get(row!.assistantId)))?.phases?.find(
      (phase) => phase.kind === "approval",
    );
    expect(card).toMatchObject({ outcome: "cancelled" });
    // The reply settles; no continuation starts and nothing is sent.
    await settle(t, busy.assistantId);
    expect((await newestAssistant(t, threadId))._id).toBe(busy.assistantId);
    expect(sent).toEqual([]);
  });

  test("an unanswered card is voided by an agent switch and can't be approved after", async () => {
    const { t, threadId } = await setup();
    const approvalId = await cardRaised(t, threadId);
    const asAlice = t.withIdentity(alice);
    await asAlice.mutation(api.agents.setThreadAgent, {
      threadId,
      agentKey: STARTER_AGENTS[0].key,
    });
    await asAlice.mutation(api.agents.setThreadAgent, { threadId, agentKey: null });
    await expect(decide(t, approvalId, "approved")).rejects.toThrow(/cancelled/);
    expect(sent).toEqual([]);
  });

  test("setting the same agent again voids nothing", async () => {
    const { t, threadId } = await setup();
    const approvalId = await cardRaised(t, threadId);
    await t.withIdentity(alice).mutation(api.agents.setThreadAgent, { threadId, agentKey: null });
    expect((await t.run((ctx) => ctx.db.get(approvalId)))?.status).toBe("pending");
  });

  test("a chat whose agent was deleted asks as plain FES AI, and Approve sends the call", async () => {
    const { t, threadId } = await setup();
    const asAlice = t.withIdentity(alice);
    const agentKey = await asAlice.mutation(api.agents.createAgent, recipe);
    await asAlice.mutation(api.agents.setThreadAgent, { threadId, agentKey });
    await asAlice.mutation(api.agents.removeAgent, { id: agentKey as Id<"agents"> });
    // The thread still names the deleted agent; it runs, and asks, as plain.
    expect((await t.run((ctx) => ctx.db.get(threadId)))?.agentId).toBe(agentKey);
    const approvalId = await cardRaised(t, threadId);
    await decide(t, approvalId, "approved");
    const continuation = await newestAssistant(t, threadId);
    const { info, result } = await callInTurn(t, continuation.streamId!);
    expect(info.agent).toBeNull();
    expect(info.approvalContinuation).toBe(approvalId);
    expect(result).toContain("email sent");
    expect(sent).toHaveLength(1);
  });
});
