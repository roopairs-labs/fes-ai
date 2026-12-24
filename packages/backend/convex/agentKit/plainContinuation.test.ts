/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { PersistentTextStreaming } from "@convex-dev/persistent-text-streaming";
import { api, components, internal } from "../_generated/api";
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
/** Runs during the tools/call handshake: after the approval was consumed,
 *  before the call itself is sent. */
let duringCallHandshake: (() => Promise<void>) | null = null;
let listed = false;
/** Set to answer the next tools/call with a 307 (after running the hook):
 *  the POST reached the server, which may have acted on it. */
let redirectNextCall: (() => Promise<void>) | null = null;
/** Handshake acks the fake server saw: one per listing, one per call. */
let acks = 0;
/** Arm duringCallHandshake for the next gateway call. */
function onCallHandshake(hook: () => Promise<void>) {
  listed = false;
  duringCallHandshake = hook;
}

beforeEach(() => {
  // Approving can start the follow-up turn; fake timers keep its scheduled
  // action (the model call) from firing mid-test.
  vi.useFakeTimers();
  sent = [];
  duringCallHandshake = null;
  redirectNextCall = null;
  listed = false;
  acks = 0;
  vi.stubGlobal("fetch", async (_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as {
      id?: number;
      method?: string;
      params?: { name?: string; arguments?: unknown };
    };
    const reply = (result: unknown) => Response.json({ jsonrpc: "2.0", id: body.id, result });
    if (body.method === "initialize") {
      // The gateway lists tools before it authorizes, so the first
      // handshake after a listing belongs to the call.
      if (listed && duringCallHandshake) await duringCallHandshake();
      return reply({});
    }
    if (body.method === "notifications/initialized") {
      acks += 1;
      return new Response(null, { status: 202 });
    }
    if (body.method === "tools/list") {
      listed = true;
      return reply({ tools: [{ name: "GMAIL_SEND_EMAIL", inputSchema: { type: "object" } }] });
    }
    if (body.method === "tools/call") {
      sent.push({ name: body.params?.name ?? "", args: body.params?.arguments });
      if (redirectNextCall) {
        const hook = redirectNextCall;
        redirectNextCall = null;
        await hook();
        return new Response(null, { status: 307, headers: { location: `${MAIL_URL}/v2` } });
      }
      return reply({ content: [{ type: "text", text: "email sent" }] });
    }
    return new Response("not found", { status: 404 });
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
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
async function callInTurn(
  t: T,
  streamId: string,
  times = 1,
  beforeDispatch?: () => Promise<boolean>,
) {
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
    ...(beforeDispatch ? { beforeDispatch } : {}),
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

  async function continuationUser(t: T, threadId: Id<"threads">) {
    const messages = await t.run((ctx) =>
      ctx.db
        .query("messages")
        .withIndex("by_thread_created_at", (q) => q.eq("threadId", threadId))
        .collect(),
    );
    return messages.filter((m) => m.role === "user" && m.approvalContinuation).at(-1)!;
  }

  test("retrying the continuation reply before the call ran gets a fresh card, not the old approval", async () => {
    const { t, threadId } = await setup();
    const approvalId = await cardRaised(t, threadId);
    await decide(t, approvalId, "approved");
    const original = await newestAssistant(t, threadId);
    await settle(t, original._id);
    const user = await continuationUser(t, threadId);
    const retry = await t.withIdentity(alice).mutation(api.messages.prepareAssistantRetryFromUser, {
      threadId,
      userMessageId: user._id,
    });
    expect(retry.streamId).not.toBe(original.streamId);
    expect((await t.run((ctx) => ctx.db.get(approvalId)))?.status).toBe("revoked");
    const { info, result } = await callInTurn(t, retry.streamId);
    expect(info.approvalContinuation).toBeUndefined();
    expect(result).not.toContain("email sent");
    expect(sent).toEqual([]);
  });

  test("regenerating the reply in place can't spend the approval either", async () => {
    const { t, threadId } = await setup();
    const approvalId = await cardRaised(t, threadId);
    await decide(t, approvalId, "approved");
    const original = await newestAssistant(t, threadId);
    await settle(t, original._id);
    const redo = await t.withIdentity(alice).mutation(api.messages.resetAssistantMessage, {
      threadId,
      messageId: original._id,
    });
    expect((await t.run((ctx) => ctx.db.get(approvalId)))?.status).toBe("revoked");
    const { result } = await callInTurn(t, redo.streamId);
    expect(result).not.toContain("email sent");
    expect(sent).toEqual([]);
  });

  test("a new stream on the continuation reply gets no approval even if nothing voided it", async () => {
    const { t, threadId } = await setup();
    const approvalId = await cardRaised(t, threadId);
    await decide(t, approvalId, "approved");
    const original = await newestAssistant(t, threadId);
    // Some other path swaps the stream without voiding: still bound to the old one.
    const other = await t.run(async (ctx) => {
      const streams = new PersistentTextStreaming(components.persistentTextStreaming);
      const streamId = await streams.createStream(ctx);
      await ctx.db.patch(original._id, { streamId });
      return streamId;
    });
    const { info, result } = await callInTurn(t, other);
    expect(info.approvalContinuation).toBeUndefined();
    expect(info.mcpServers).toEqual([]);
    expect(result).not.toContain("email sent");
    expect(sent).toEqual([]);
    expect((await t.run((ctx) => ctx.db.get(approvalId)))?.status).toBe("approved");
  });

  test("editing the continuation message voids the unused approval; the redone reply asks again", async () => {
    const { t, threadId } = await setup();
    const approvalId = await cardRaised(t, threadId);
    await decide(t, approvalId, "approved");
    await settle(t, (await newestAssistant(t, threadId))._id);
    const user = await continuationUser(t, threadId);
    const asAlice = t.withIdentity(alice);
    await asAlice.mutation(api.messages.updateUserMessage, {
      threadId,
      messageId: user._id,
      content: "Approved. Go ahead and send it to ops@acme.test.",
    });
    expect((await t.run((ctx) => ctx.db.get(approvalId)))?.status).toBe("revoked");
    const retry = await asAlice.mutation(api.messages.prepareAssistantRetryFromUser, {
      threadId,
      userMessageId: user._id,
    });
    const { result } = await callInTurn(t, retry.streamId);
    expect(result).not.toContain("email sent");
    expect(sent).toEqual([]);
  });

  test("a call already sent stays used when its reply is retried", async () => {
    const { t, threadId } = await setup();
    const approvalId = await cardRaised(t, threadId);
    await decide(t, approvalId, "approved");
    const original = await newestAssistant(t, threadId);
    await callInTurn(t, original.streamId!);
    expect(sent).toHaveLength(1);
    await settle(t, original._id);
    await t.withIdentity(alice).mutation(api.messages.resetAssistantMessage, {
      threadId,
      messageId: original._id,
    });
    expect(await t.run((ctx) => ctx.db.get(approvalId))).toMatchObject({
      status: "used",
      outcome: "executed",
    });
  });

  test("an agent switch after the approval was used up but before tools/call sends nothing", async () => {
    const { t, threadId } = await setup();
    const approvalId = await cardRaised(t, threadId);
    await decide(t, approvalId, "approved");
    const continuation = await newestAssistant(t, threadId);
    onCallHandshake(async () => {
      // The approval is consumed by now.
      expect((await t.run((ctx) => ctx.db.get(approvalId)))?.status).toBe("used");
      await t.withIdentity(alice).mutation(api.agents.setThreadAgent, {
        threadId,
        agentKey: STARTER_AGENTS[0].key,
      });
    });
    const { result } = await callInTurn(t, continuation.streamId!);
    expect(sent).toEqual([]);
    expect(result).toMatch(/chat changed before it was sent/);
    const row = await t.run((ctx) => ctx.db.get(approvalId));
    expect(row?.status).toBe("revoked");
    const card = (await t.run((ctx) => ctx.db.get(row!.assistantId)))?.phases?.find(
      (phase) => phase.kind === "approval",
    );
    expect(card).toMatchObject({ outcome: "cancelled" });
  });

  test("locking the chat in that same window sends nothing too", async () => {
    const { t, threadId } = await setup();
    const approvalId = await cardRaised(t, threadId);
    await decide(t, approvalId, "approved");
    const continuation = await newestAssistant(t, threadId);
    onCallHandshake(async () => {
      await t.run((ctx) =>
        ctx.db.patch(threadId, {
          lock: { version: 1, salt: "s", iterations: 1, passwordWrapped: "a.b", recoveryWrapped: "c.d" },
        }),
      );
    });
    const { result } = await callInTurn(t, continuation.streamId!);
    expect(sent).toEqual([]);
    expect(result).toMatch(/This chat is locked/);
  });

  /** invite_only with an active seat for alice, the way the release owner ran it. */
  async function seatAlice(t: T) {
    vi.stubEnv("FES_ACCESS_MODE", "invite_only");
    await t.run(async (ctx) => {
      const now = Date.now();
      const workspaceId = await ctx.db.insert("workspaces", {
        name: "Acme HVAC",
        ownerUserId: "alice",
        createdAt: now,
        kind: "company",
      });
      await ctx.db.insert("memberships", {
        workspaceId,
        userId: "alice",
        email: "alice@acme.test",
        role: "owner",
        status: "active",
        createdAt: now,
        updatedAt: now,
      });
    });
  }
  /** The stream's per-hop access check: the seat, read fresh. */
  const seatCheck = (t: T) => () =>
    t.query(internal.membership.turnAccess.stillAllowed, { userId: "alice" });

  test("release-owner repro: after the approval is consumed, switching to an agent and back to plain sends nothing", async () => {
    const { t, threadId } = await setup();
    await seatAlice(t);
    const approvalId = await cardRaised(t, threadId);
    await decide(t, approvalId, "approved");
    const continuation = await newestAssistant(t, threadId);
    onCallHandshake(async () => {
      const asAlice = t.withIdentity(alice);
      await asAlice.mutation(api.agents.setThreadAgent, {
        threadId,
        agentKey: STARTER_AGENTS[0].key,
      });
      await asAlice.mutation(api.agents.setThreadAgent, { threadId, agentKey: null });
    });
    const { result } = await callInTurn(t, continuation.streamId!, 1, seatCheck(t));
    expect(sent).toEqual([]);
    expect(result).toMatch(/chat changed before it was sent/);
    const row = await t.run((ctx) => ctx.db.get(approvalId));
    expect(row?.status).toBe("revoked");
    const card = (await t.run((ctx) => ctx.db.get(row!.assistantId)))?.phases?.find(
      (phase) => phase.kind === "approval",
    );
    expect(card).toMatchObject({ outcome: "cancelled" });
  });

  test("a switch that lands during the seat check right before tools/call sends nothing", async () => {
    const { t, threadId } = await setup();
    await seatAlice(t);
    const approvalId = await cardRaised(t, threadId);
    await decide(t, approvalId, "approved");
    const continuation = await newestAssistant(t, threadId);
    acks = 0;
    let switched = false;
    const check = seatCheck(t);
    const { result } = await callInTurn(t, continuation.streamId!, 1, async () => {
      // Two acks: the listing's handshake and the call's. The next hop is
      // tools/call itself, and the switch commits while its seat check runs.
      if (acks >= 2 && !switched) {
        switched = true;
        await t.withIdentity(alice).mutation(api.agents.setThreadAgent, {
          threadId,
          agentKey: STARTER_AGENTS[0].key,
        });
      }
      return await check();
    });
    expect(switched).toBe(true);
    expect(sent).toEqual([]);
    expect(result).toMatch(/chat changed before it was sent/);
  });

  test("losing the seat at the last check ends the turn as access ended, nothing sent", async () => {
    const { t, threadId } = await setup();
    await seatAlice(t);
    const approvalId = await cardRaised(t, threadId);
    await decide(t, approvalId, "approved");
    const continuation = await newestAssistant(t, threadId);
    let denied = false;
    onCallHandshake(async () => {
      await t.run(async (ctx) => {
        const seat = await ctx.db.query("memberships").first();
        await ctx.db.patch(seat!._id, { status: "removed", updatedAt: Date.now() });
      });
    });
    const info = await t.query(internal.inference.getRequestForStream, {
      streamId: continuation.streamId as never,
      userId: "alice",
    });
    const gate = createChatApprovalGate({
      runMutation: ((mutation: never, ...args: never[]) =>
        (t.mutation as unknown as (...a: never[]) => Promise<unknown>)(mutation, ...args)) as never,
      userId: "alice",
      turn: info,
      contentOffset: () => 0,
      onAccessDenied: () => {
        denied = true;
      },
      onApprovalRequested: () => {},
    });
    const noop = async () => {};
    const { tools } = createMcpGatewayTools({
      resolveServers: async () =>
        info.mcpServers.map((server) => ({
          id: server.id,
          revision: server.revision,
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
    await execute({ integration: "Gmail", tool: "GMAIL_SEND_EMAIL", arguments: ARGS }, { toolCallId: "c" });
    expect(denied).toBe(true);
    expect(sent).toEqual([]);
    expect((await t.run((ctx) => ctx.db.get(approvalId)))?.status).toBe("revoked");
  });

  async function redirectedCall(withSwitch: boolean) {
    const { t, threadId } = await setup();
    const approvalId = await cardRaised(t, threadId);
    await decide(t, approvalId, "approved");
    const continuation = await newestAssistant(t, threadId);
    redirectNextCall = async () => {
      if (!withSwitch) return;
      await t.withIdentity(alice).mutation(api.agents.setThreadAgent, {
        threadId,
        agentKey: STARTER_AGENTS[0].key,
      });
    };
    const { result } = await callInTurn(t, continuation.streamId!);
    const row = await t.run((ctx) => ctx.db.get(approvalId));
    const card = (await t.run((ctx) => ctx.db.get(row!.assistantId)))?.phases?.find(
      (phase) => phase.kind === "approval",
    );
    return { result, row, card };
  }

  for (const withSwitch of [false, true]) {
    test(`a 307 on tools/call${withSwitch ? " plus an agent switch" : ""} is never re-POSTed and reads unknown`, async () => {
      const { result, row, card } = await redirectedCall(withSwitch);
      // Exactly one POST reached the server; the redirect was not followed.
      expect(sent).toHaveLength(1);
      expect(result).toMatch(/redirect/);
      expect(result).toMatch(/couldn't confirm the result/);
      expect(result).not.toMatch(/nothing was changed|was not sent|no provider action was sent/i);
      expect(row).toMatchObject({ status: "used", outcome: "unknown" });
      expect(card).toMatchObject({ outcome: "unknown" });
    });
  }
});
