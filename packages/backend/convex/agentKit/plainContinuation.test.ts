/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { PersistentTextStreaming } from "@convex-dev/persistent-text-streaming";
import { api, components, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { APPROVAL_RETENTION_MS } from "../agentApprovals";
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
  args = ARGS,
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
        { integration: "Gmail", tool: "GMAIL_SEND_EMAIL", arguments: args },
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
    // The same call a second time in that turn neither runs nor asks again.
    expect(results[1]).toMatch(/Not run again/);
    expect(sent).toHaveLength(1);
    expect(await approvalsIn(t, threadId)).toHaveLength(1);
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
    // Closed when its own reply ended, so nothing can use it any more.
    expect((await t.run((ctx) => ctx.db.get(approvalId)))?.status).toBe("revoked");
  });

  /** The approval's row and what its card says. */
  async function approvalState(t: T, approvalId: Id<"agentApprovals">) {
    return await t.run(async (ctx) => {
      const row = (await ctx.db.get(approvalId))!;
      const [card] = ((await ctx.db.get(row.assistantId))?.phases ?? []).flatMap((phase) =>
        phase.kind === "approval" && phase.approvalId === approvalId ? [phase] : [],
      );
      return { status: row.status, decision: card?.decision, outcome: card?.outcome };
    });
  }

  test.each([
    ["finished in words", (t: T, id: Id<"messages">) => settle(t, id)],
    [
      "failed",
      async (t: T, id: Id<"messages">) => {
        const { streamId } = (await t.run((ctx) => ctx.db.get(id)))!;
        await t.mutation(internal.streamWatchdog.failTurnForStream, {
          streamId: streamId!,
          content: "The model is unavailable.",
        });
      },
    ],
  ])("a reply that %s without making the call closes its card", async (_how, end) => {
    const { t, threadId } = await setup();
    const approvalId = await cardRaised(t, threadId);
    await decide(t, approvalId, "approved");
    expect(await approvalState(t, approvalId)).toEqual({ status: "approved", decision: "approved" });
    await end(t, (await newestAssistant(t, threadId))._id);
    expect(await approvalState(t, approvalId)).toEqual({
      status: "revoked",
      decision: "approved",
      outcome: "cancelled",
    });
  });

  test("a reply that ends after making the call leaves its card alone, result saved or not", async () => {
    const { t, threadId } = await setup();
    const approvalId = await cardRaised(t, threadId);
    await decide(t, approvalId, "approved");
    const reply = await newestAssistant(t, threadId);
    await callInTurn(t, reply.streamId!);
    await settle(t, reply._id);
    const ran = { status: "used", decision: "approved", outcome: "executed" };
    expect(await approvalState(t, approvalId)).toEqual(ran);

    // The reply died between using the approval and saving the result: it may
    // have been sent, so nothing may say it wasn't.
    await t.run(async (ctx) => {
      await ctx.db.patch(approvalId, { outcome: undefined });
      const row = (await ctx.db.get(approvalId))!;
      const message = (await ctx.db.get(row.assistantId))!;
      await ctx.db.patch(message._id, {
        phases: message.phases!.map((phase) => ({ ...phase, outcome: undefined })),
      });
    });
    await settle(t, reply._id);
    expect(await approvalState(t, approvalId)).toEqual({ status: "used", decision: "approved" });
  });

  test("another reply ending doesn't close an approval whose own reply is still running", async () => {
    const { t, threadId } = await setup();
    const approvalId = await cardRaised(t, threadId);
    const older = await newestAssistant(t, threadId);
    await decide(t, approvalId, "approved");
    const reply = await newestAssistant(t, threadId);
    await settle(t, older._id);
    expect((await approvalState(t, approvalId)).status).toBe("approved");
    expect((await callInTurn(t, reply.streamId!)).result).toContain("email sent");
  });

  test("two approvals at once: each reply gets its own call to run and leaves the other", async () => {
    const { t, threadId } = await setup();
    const first = await cardRaised(t, threadId);
    const busy = await userTurn(t, threadId);
    const other = '{"subject":"Ice machine down","to":"ops@acme.test"}';
    await callInTurn(t, busy.streamId, 1, undefined, other);
    const second = (await approvalsIn(t, threadId)).find((row) => row._id !== first)!._id;
    // Both approved while a reply is still running, so both wait.
    await decide(t, first, "approved");
    await decide(t, second, "approved");
    await settle(t, busy.assistantId);

    for (const [mine, args] of [[first, ARGS], [second, other]]) {
      const reply = await newestAssistant(t, threadId);
      const { info, result } = await callInTurn(t, reply.streamId!, 1, undefined, args);
      expect(info.approvalContinuation).toBe(mine);
      expect(info.approvedCall).toEqual({ approvalId: mine, integration: "Gmail", tool: "GMAIL_SEND_EMAIL", arguments: args });
      const told = JSON.stringify(info.messages);
      expect(told.match(/FES AI makes that call itself before this reply/g)).toHaveLength(1);
      if (mine === first) {
        expect(told).toMatch(/it runs only in the reply that approval started\. Do not run it in this one/);
      }
      expect(result).toContain("email sent");
      await settle(t, reply._id);
    }
    expect(sent).toHaveLength(2);
    expect((await approvalsIn(t, threadId)).map((row) => row.status)).toEqual(["used", "used"]);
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

  type Assistant = Awaited<ReturnType<typeof newestAssistant>>;
  type RunningChat = { threadId: Id<"threads">; asking: Assistant; reply: Assistant };
  type Redone = { assistantId: Id<"messages">; streamId: string };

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
    expect(JSON.stringify(info.messages)).toContain(
      "it did not run. Do not run it unless the user asks for it again, which needs a new approval.",
    );
    expect(result).toMatch(/Not run yet/);
    expect(sent).toEqual([]);

    // The fresh card is a real one: approving it sends the call, once.
    const [fresh] = (await approvalsIn(t, threadId)).filter((row) => row.status === "pending");
    expect(fresh.assistantId).toBe(retry.assistantId);
    await settle(t, retry.assistantId);
    await decide(t, fresh._id, "approved");
    const next = await newestAssistant(t, threadId);
    expect((await callInTurn(t, next.streamId!)).result).toContain("email sent");
    expect(sent).toHaveLength(1);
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
    expect(result).toMatch(/Not run yet/);
    expect(sent).toEqual([]);
  });

  test("Retry twice shows a card each time, though the model numbers its calls the same way", async () => {
    const { t, threadId } = await setup();
    await decide(t, await cardRaised(t, threadId), "approved");
    const reply = await newestAssistant(t, threadId);
    await settle(t, reply._id);
    const cards: string[] = [];
    for (let i = 0; i < 2; i += 1) {
      const redo = await t.withIdentity(alice).mutation(api.messages.resetAssistantMessage, {
        threadId,
        messageId: reply._id,
      });
      // The first call of every turn here has the id call_0. Asked twice in
      // one reply, it is the same call, so it shows the card that reply has.
      expect((await callInTurn(t, redo.streamId)).result).toMatch(/Not run yet/);
      expect((await callInTurn(t, redo.streamId)).result).toMatch(/Not run yet/);
      await settle(t, reply._id);
      const shown = ((await t.run((ctx) => ctx.db.get(reply._id)))?.phases ?? []).flatMap((phase) =>
        phase.kind === "approval" && phase.approvalId ? [phase.approvalId] : [],
      );
      expect(shown).toHaveLength(1);
      cards.push(shown[0]);
    }
    expect(cards[1]).not.toBe(cards[0]);
    await decide(t, cards[1] as Id<"agentApprovals">, "approved");
    const next = await newestAssistant(t, threadId);
    expect((await callInTurn(t, next.streamId!)).result).toContain("email sent");
    expect(sent).toHaveLength(1);
  });

  test("Retry still asks again the next day, once the saved approval was cleaned up", async () => {
    const { t, threadId } = await setup();
    const approvalId = await cardRaised(t, threadId);
    await decide(t, approvalId, "approved");
    const original = await newestAssistant(t, threadId);
    await settle(t, original._id);
    await t.mutation(internal.agentApprovals.pruneExpiredApprovals, {
      now: Date.now() + APPROVAL_RETENTION_MS + 60_000,
    });
    expect(await approvalsIn(t, threadId)).toEqual([]);
    const redo = await t.withIdentity(alice).mutation(api.messages.resetAssistantMessage, {
      threadId,
      messageId: original._id,
    });
    const { result } = await callInTurn(t, redo.streamId);
    expect(result).toMatch(/Not run yet/);
    expect(sent).toEqual([]);
  });

  test("Retry the next day can't run an action again if it ran, or may have", async () => {
    const { t, threadId } = await setup();
    const approvalId = await cardRaised(t, threadId);
    const asking = await newestAssistant(t, threadId);
    await decide(t, approvalId, "approved");
    const original = await newestAssistant(t, threadId);
    await callInTurn(t, original.streamId!);
    await settle(t, original._id);
    await t.mutation(internal.agentApprovals.pruneExpiredApprovals, {
      now: Date.now() + APPROVAL_RETENTION_MS + 60_000,
    });
    expect(await approvalsIn(t, threadId)).toEqual([]);
    // What the card says is all that is left: sent, no answer, never saved.
    for (const outcome of ["executed", "unknown", undefined] as const) {
      await t.run(async (ctx) => {
        const { phases } = (await ctx.db.get(asking._id))!;
        await ctx.db.patch(asking._id, {
          phases: phases!.map((phase) => (phase.kind === "approval" ? { ...phase, outcome } : phase)),
        });
      });
      const redo = await t.withIdentity(alice).mutation(api.messages.resetAssistantMessage, {
        threadId,
        messageId: original._id,
      });
      expect((await callInTurn(t, redo.streamId)).info.mcpServers).toEqual([]);
      await settle(t, original._id);
    }
    expect(sent).toHaveLength(1);
  });

  test("Retry asks again after the integration was reconnected", async () => {
    const { t, threadId, serverId } = await setup();
    const approvalId = await cardRaised(t, threadId);
    await decide(t, approvalId, "approved");
    const original = await newestAssistant(t, threadId);
    await settle(t, original._id);
    // Why the reply couldn't make the call, and what the user fixed.
    await t.run((ctx) => ctx.db.patch(serverId, { authRevision: 2 }));
    const redo = await t.withIdentity(alice).mutation(api.messages.resetAssistantMessage, {
      threadId,
      messageId: original._id,
    });
    const { result } = await callInTurn(t, redo.streamId);
    expect(result).toMatch(/Not run yet/);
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
    expect(result).toMatch(/Not run yet/);
    expect(sent).toEqual([]);
  });

  test("editing the message behind a card cancels an approval that waits for that reply to end", async () => {
    const { t, threadId } = await setup();
    const asking = await userTurn(t, threadId);
    await callInTurn(t, asking.streamId);
    const [card] = await approvalsIn(t, threadId);
    // Approved while the reply that asked is still being written.
    await decide(t, card._id, "approved");
    const asAlice = t.withIdentity(alice);
    await asAlice.mutation(api.messages.updateUserMessage, {
      threadId,
      messageId: asking.userMessageId,
      content: "Never mind the email. What temperature is safe?",
    });
    const redone = await asAlice.mutation(api.messages.prepareAssistantRetryFromUser, {
      threadId,
      userMessageId: asking.userMessageId,
    });
    await settle(t, redone.assistantId);
    // Its card went with the old reply, so nothing may start on its own.
    expect((await newestAssistant(t, threadId))._id).toBe(redone.assistantId);
    expect((await t.run((ctx) => ctx.db.get(card._id)))?.status).toBe("revoked");
    expect(sent).toEqual([]);
  });

  test("Retry on the reply behind a card cancels an approval that waits for another reply to end", async () => {
    const { t, threadId } = await setup();
    const approvalId = await cardRaised(t, threadId);
    const asking = await newestAssistant(t, threadId);
    const busy = await userTurn(t, threadId);
    await decide(t, approvalId, "approved");
    const redone = await t.withIdentity(alice).mutation(api.messages.resetAssistantMessage, {
      threadId,
      messageId: asking._id,
    });
    expect((await callInTurn(t, redone.streamId)).result).toMatch(/Not run yet/);
    await settle(t, redone.assistantId);
    await settle(t, busy.assistantId);
    // Only the new card can send it; the old approval would make it twice.
    expect((await newestAssistant(t, threadId))._id).toBe(busy.assistantId);
    expect((await approvalsIn(t, threadId)).map((row) => row.status).sort()).toEqual(["pending", "revoked"]);
    expect(sent).toEqual([]);
  });

  type Redo = (t: T, chat: RunningChat) => Promise<Redone>;

  /** Ways the card goes away while the reply its approval started is running.
   *  Each returns the reply that takes over. */
  const cardGone: [string, Redo][] = [
    [
      "running while the reply with the card is retried",
      async (t, { threadId, asking }) =>
        await t.withIdentity(alice).mutation(api.messages.resetAssistantMessage, {
          threadId,
          messageId: asking._id,
        }),
    ],
    [
      "running while the message behind the card is edited",
      async (t, { threadId }) => {
        const asked = await t.run((ctx) =>
          ctx.db
            .query("messages")
            .withIndex("by_thread_created_at", (q) => q.eq("threadId", threadId))
            .first(),
        );
        const asAlice = t.withIdentity(alice);
        await asAlice.mutation(api.messages.updateUserMessage, {
          threadId,
          messageId: asked!._id,
          content: "Email ops that the walk-in is at 50F.",
        });
        return await asAlice.mutation(api.messages.prepareAssistantRetryFromUser, {
          threadId,
          userMessageId: asked!._id,
        });
      },
    ],
  ];

  /** Ways an approval is cancelled while the reply it started is running.
   *  Each returns the reply that takes over. */
  const redoing: [string, Redo][] = [
    [
      "stopped and retried",
      async (t, { threadId, reply }) => {
        const asAlice = t.withIdentity(alice);
        await asAlice.mutation(api.messages.updateAssistantMessage, {
          threadId,
          messageId: reply._id,
          status: "stopped",
        });
        return await asAlice.mutation(api.messages.resetAssistantMessage, {
          threadId,
          messageId: reply._id,
        });
      },
    ],
    [
      "redone because its message was edited",
      async (t, { threadId }) => {
        const user = await continuationUser(t, threadId);
        const asAlice = t.withIdentity(alice);
        await asAlice.mutation(api.messages.updateUserMessage, {
          threadId,
          messageId: user._id,
          content: "Approved. Go ahead and send it.",
        });
        return await asAlice.mutation(api.messages.prepareAssistantRetryFromUser, {
          threadId,
          userMessageId: user._id,
        });
      },
    ],
    ...cardGone,
  ];

  test.each(redoing)("an approved reply that is %s puts up no second card", async (_how, redo) => {
    const { t, threadId } = await setup();
    const approvalId = await cardRaised(t, threadId);
    const asking = await newestAssistant(t, threadId);
    await decide(t, approvalId, "approved");
    const reply = await newestAssistant(t, threadId);
    // The approved reply has read its request and is about to make the call.
    let redone: Redone | undefined;
    const late = await callInTurn(t, reply.streamId!, 1, async () => {
      if (!redone) {
        redone = await redo(t, { threadId, asking, reply });
        expect((await callInTurn(t, redone.streamId)).result).toMatch(/Not run yet/);
      }
      return true;
    });
    expect(late.info.approvalContinuation).toBe(approvalId);
    expect(late.result).toMatch(/has been cancelled/);
    expect(sent).toEqual([]);

    // One card waits, on the reply that took over, and it sends once.
    const waiting = (await approvalsIn(t, threadId)).filter((row) => row.status === "pending");
    expect(waiting.map((row) => row.assistantId)).toEqual([redone!.assistantId]);
    for (const id of new Set([reply._id, redone!.assistantId])) await settle(t, id);
    await decide(t, waiting[0]._id, "approved");
    const next = await newestAssistant(t, threadId);
    expect((await callInTurn(t, next.streamId!)).result).toContain("email sent");
    expect(sent).toHaveLength(1);
  });

  test.each(cardGone)("an approved reply that is %s just before its call leaves sends nothing", async (_how, redo) => {
    const { t, threadId } = await setup();
    const approvalId = await cardRaised(t, threadId);
    const asking = await newestAssistant(t, threadId);
    await decide(t, approvalId, "approved");
    const reply = await newestAssistant(t, threadId);
    let redone: Redone | undefined;
    onCallHandshake(async () => {
      if (redone) return;
      expect((await t.run((ctx) => ctx.db.get(approvalId)))?.status).toBe("used");
      redone = await redo(t, { threadId, asking, reply });
      expect((await callInTurn(t, redone.streamId)).result).toMatch(/Not run yet/);
    });
    const { result } = await callInTurn(t, reply.streamId!);
    expect(sent).toEqual([]);
    expect(result).toMatch(/chat changed before it was sent/);

    // Only the new card is left to approve, and it sends once.
    const rows = await approvalsIn(t, threadId);
    expect(rows.map((row) => row.status).sort()).toEqual(["pending", "revoked"]);
    const fresh = rows.find((row) => row.status === "pending")!;
    expect(fresh.assistantId).toBe(redone!.assistantId);
    for (const id of [reply._id, redone!.assistantId]) await settle(t, id);
    await decide(t, fresh._id, "approved");
    const next = await newestAssistant(t, threadId);
    expect((await callInTurn(t, next.streamId!)).result).toContain("email sent");
    expect(sent).toHaveLength(1);
  });

  test("an approved reply that starts late, after its approval was cancelled, can't ask either", async () => {
    const { t, threadId } = await setup();
    const approvalId = await cardRaised(t, threadId);
    const asking = await newestAssistant(t, threadId);
    await decide(t, approvalId, "approved");
    const reply = await newestAssistant(t, threadId);
    const redone = await t.withIdentity(alice).mutation(api.messages.resetAssistantMessage, {
      threadId,
      messageId: asking._id,
    });
    expect((await callInTurn(t, redone.streamId)).result).toMatch(/Not run yet/);
    expect((await callInTurn(t, reply.streamId!)).info.mcpServers).toEqual([]);
    const waiting = (await approvalsIn(t, threadId)).filter((row) => row.status === "pending");
    expect(waiting.map((row) => row.assistantId)).toEqual([asking._id]);
  });

  test("switching the agent and back while the approved reply runs doesn't put its card up again", async () => {
    const { t, threadId } = await setup();
    const approvalId = await cardRaised(t, threadId);
    await decide(t, approvalId, "approved");
    const reply = await newestAssistant(t, threadId);
    const { result } = await callInTurn(t, reply.streamId!, 1, async () => {
      const asAlice = t.withIdentity(alice);
      await asAlice.mutation(api.agents.setThreadAgent, { threadId, agentKey: STARTER_AGENTS[0].key });
      await asAlice.mutation(api.agents.setThreadAgent, { threadId, agentKey: null });
      return true;
    });
    expect(result).toMatch(/has been cancelled/);
    expect((await approvalsIn(t, threadId)).map((row) => row.status)).toEqual(["revoked"]);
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
    const redo = await t.withIdentity(alice).mutation(api.messages.resetAssistantMessage, {
      threadId,
      messageId: original._id,
    });
    expect(await t.run((ctx) => ctx.db.get(approvalId))).toMatchObject({
      status: "used",
      outcome: "executed",
    });
    // It ran, so the redone reply can't offer to run it a second time.
    expect((await callInTurn(t, redo.streamId)).info.mcpServers).toEqual([]);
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
