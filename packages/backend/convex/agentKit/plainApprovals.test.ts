/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import schema from "../schema";
import { mcpServerRevision } from "./binding";
import { PLAIN_CHAT_APPROVAL_KEY } from "./policy";

/* Approvals in a chat with no agent. Same ledger and the same rules as an
   agent's (full arguments, server row and revision, thread, one use, user's
   own session), bound to the thread staying agent-free instead of to an
   agent recipe. The card is raised by FES AI and lists what the call would
   do in plain words. */

const modules = import.meta.glob("/convex/**/*.ts");

const alice = {
  subject: "alice",
  issuer: "https://test.fes.ai",
  tokenIdentifier: "https://test.fes.ai|alice",
};

const ARGS = '{"to":"ops@acme.test","subject":"Walk-in at 50F"}';

beforeEach(() => {
  // Approving can start the follow-up turn; fake timers keep its scheduled
  // action (the model call) from firing mid-test.
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

async function setup() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  const ids = await t.run(async (ctx) => {
    const now = Date.now();
    const threadId = await ctx.db.insert("threads", {
      userId: "alice",
      title: "Cooler",
      createdAt: now,
      updatedAt: now,
    });
    const assistantId = await ctx.db.insert("messages", {
      threadId,
      userId: "alice",
      role: "assistant",
      content: "",
      createdAt: now,
      updatedAt: now,
      status: "complete",
      phases: [{ kind: "mcp", pending: true, contentOffset: 4 }],
    });
    const serverId = await ctx.db.insert("mcpServers", {
      userId: "alice",
      name: "Gmail",
      url: "https://mail.example.com/mcp",
      enabled: true,
      createdAt: now,
      updatedAt: now,
    });
    return { threadId, assistantId, serverId };
  });
  const serverRevision = await t.run(async (ctx) =>
    mcpServerRevision((await ctx.db.get(ids.serverId))!),
  );
  const action = {
    userId: "alice",
    threadId: ids.threadId,
    agentKey: PLAIN_CHAT_APPROVAL_KEY,
    serverId: ids.serverId,
    serverRevision,
    tool: "GMAIL_SEND_EMAIL",
    arguments: ARGS,
  };
  const request = (overrides: Record<string, unknown> = {}) =>
    t.mutation(internal.agentApprovals.requestApproval, {
      ...action,
      integration: "Gmail",
      assistantId: ids.assistantId,
      actions: ["Send email with Gmail"],
      ...overrides,
    } as never) as Promise<Id<"agentApprovals">>;
  // The stream passes the continuation turn's approval id; by default this
  // stands in with the thread's newest row, the one the test just raised.
  const consume = async (overrides: Record<string, unknown> = {}) => {
    const newest = await t.run((ctx) =>
      ctx.db
        .query("agentApprovals")
        .withIndex("by_thread_and_status", (q) => q.eq("threadId", ids.threadId))
        .collect(),
    );
    const approvalId = newest.sort((a, b) => b._creationTime - a._creationTime)[0]?._id;
    if (!approvalId && !overrides.approvalId) return null;
    return (await t.mutation(internal.agentApprovals.consumeApproval, {
      ...action,
      approvalId,
      ...overrides,
    } as never)) as Id<"agentApprovals"> | null;
  };
  const decide = (approvalId: Id<"agentApprovals">, decision: "approved" | "denied" = "approved") =>
    t.withIdentity(alice).mutation(api.agentApprovals.decideApproval, { approvalId, decision });
  const card = async () => (await t.run((ctx) => ctx.db.get(ids.assistantId)))?.phases?.[0];
  return { t, ...ids, request, consume, decide, card };
}

describe("plain-chat approvals", () => {
  test("a card from FES AI, in plain words, replaces the pending chip", async () => {
    const { t, request, card } = await setup();
    const approvalId = await request();
    expect(await card()).toMatchObject({
      kind: "approval",
      approvalId,
      agentName: "FES AI",
      tool: "GMAIL_SEND_EMAIL",
      server: "Gmail",
      actions: ["Send email with Gmail"],
      contentOffset: 4,
    });
    const row = await t.run((ctx) => ctx.db.get(approvalId));
    expect(row).toMatchObject({ agentKey: PLAIN_CHAT_APPROVAL_KEY, agentName: "FES AI", status: "pending" });
    expect(row?.agentRevision).toBeUndefined();
  });

  test("nothing runs before the user approves, and an approval runs once", async () => {
    const { request, consume, decide } = await setup();
    const approvalId = await request();
    expect(await consume()).toBeNull();
    expect(await decide(approvalId)).toEqual({ status: "approved" });
    expect(await consume({ arguments: '{"to":"else@acme.test","subject":"Walk-in at 50F"}' })).toBeNull();
    expect(await consume()).toBe(approvalId);
    expect(await consume()).toBeNull();
  });

  test("deny: nothing runs, and the card records the refusal for the next reply", async () => {
    const { request, consume, decide, card } = await setup();
    const approvalId = await request();
    expect(await decide(approvalId, "denied")).toEqual({ status: "denied" });
    expect(await consume()).toBeNull();
    expect(await card()).toMatchObject({ decision: "denied" });
  });

  test("an approval is void once the chat switches to an agent", async () => {
    const { t, threadId, request, consume, decide } = await setup();
    const approvalId = await request();
    await decide(approvalId);
    await t.run((ctx) => ctx.db.patch(threadId, { agentId: "starter:parts-finder" }));
    expect(await consume()).toBeNull();
    expect((await t.run((ctx) => ctx.db.get(approvalId)))?.status).toBe("revoked");
  });

  test("the plain-chat key is refused on a chat that runs as an agent", async () => {
    const { t, threadId, request } = await setup();
    await t.run((ctx) => ctx.db.patch(threadId, { agentId: "starter:parts-finder" }));
    await expect(request()).rejects.toThrow(/agent changed/);
  });

  test("an agent's approval never satisfies a plain-chat call, or the reverse", async () => {
    const { t, request, consume, decide } = await setup();
    const approvalId = await request();
    await decide(approvalId);
    expect(await consume({ agentKey: "starter:parts-finder" })).toBeNull();
    expect((await t.run((ctx) => ctx.db.get(approvalId)))?.status).toBe("approved");
  });

  test("an older caller with no `actions` still raises a card (old client shape)", async () => {
    const { request, card } = await setup();
    await request({ actions: undefined });
    const phase = await card();
    expect(phase).toMatchObject({ kind: "approval", agentName: "FES AI", tool: "GMAIL_SEND_EMAIL" });
    expect((phase as { actions?: unknown }).actions).toBeUndefined();
  });

  const messagesOf = (t: Awaited<ReturnType<typeof setup>>["t"], threadId: Id<"threads">) =>
    t.run((ctx) =>
      ctx.db
        .query("messages")
        .withIndex("by_thread_created_at", (q) => q.eq("threadId", threadId))
        .collect(),
    );

  test("Approve continues the chat: a follow-up turn tied to the approval, still with no agent", async () => {
    const { t, threadId, request, decide } = await setup();
    const approvalId = await request();
    await decide(approvalId);
    const messages = await messagesOf(t, threadId);
    const userTurn = messages.find((m) => m.role === "user");
    expect(userTurn?.approvalContinuation).toBe(approvalId);
    expect(userTurn?.content).toBe("Approved: Send email with Gmail.");
    const assistant = messages.filter((m) => m.role === "assistant").at(-1)!;
    const info = await t.query(internal.inference.getRequestForStream, {
      streamId: assistant.streamId!,
      userId: "alice",
    });
    expect(info.agent).toBeNull();
  });

  test("Deny starts no turn; the next reply's history says the user said no", async () => {
    const { t, threadId, request, decide } = await setup();
    const approvalId = await request();
    await decide(approvalId, "denied");
    const messages = await messagesOf(t, threadId);
    expect(messages.filter((m) => m.role === "user")).toEqual([]);
    const { assistantHistoryEvents } = await import("../inference/attachments");
    const events = assistantHistoryEvents(messages.find((m) => m.role === "assistant")! as never);
    expect(events.join("\n")).toMatch(/the user denied it\. Do not run it\./);
  });

  test("a locked chat raises no card, and locking voids an approval", async () => {
    const lock = { version: 1, salt: "s", iterations: 1, passwordWrapped: "a.b", recoveryWrapped: "c.d" };
    const first = await setup();
    await first.t.run((ctx) => ctx.db.patch(first.threadId, { lock }));
    await expect(first.request()).rejects.toThrow(/locked/);
    const second = await setup();
    const approvalId = await second.request();
    await second.decide(approvalId);
    await second.t.run((ctx) => ctx.db.patch(second.threadId, { lock }));
    expect(await second.consume()).toBeNull();
  });

  test("an incognito chat keeps no approval rows, and a purge leaves none behind", async () => {
    const { t, threadId, assistantId, request } = await setup();
    await t.run((ctx) => ctx.db.patch(threadId, { incognito: true }));
    await expect(request()).rejects.toThrow(/incognito/);
    const rows = () =>
      t.run((ctx) =>
        ctx.db
          .query("agentApprovals")
          .withIndex("by_thread_and_status", (q) => q.eq("threadId", threadId))
          .collect(),
      );
    expect(await rows()).toEqual([]);
    // Even a row written before the chat went incognito is purged.
    await t.run((ctx) =>
      ctx.db.insert("agentApprovals", {
        userId: "alice",
        threadId,
        assistantId,
        agentKey: PLAIN_CHAT_APPROVAL_KEY,
        agentName: "FES AI",
        integration: "Gmail",
        tool: "GMAIL_SEND_EMAIL",
        arguments: ARGS,
        status: "pending",
        createdAt: Date.now(),
      }),
    );
    await t.withIdentity(alice).mutation(api.threads.purgeIncognito, { threadId });
    expect(await rows()).toEqual([]);
  });
});
