/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import schema from "../schema";
import { APPROVAL_RETENTION_MS, APPROVAL_TTL_MS } from "../agentApprovals";
import { mcpServerRevision, sha256Hex } from "./binding";

/* The approval ledger's bindings: what an approval is tied to (full
   arguments, the resolved server row and its config, the agent and its
   revision, the thread) and what voids it. */

const modules = import.meta.glob("/convex/**/*.ts");

const alice = {
  subject: "alice",
  issuer: "https://test.fes.ai",
  tokenIdentifier: "https://test.fes.ai|alice",
};

const recipe = {
  name: "Walk-in Watch",
  description: "Keeps an eye on the walk-in cooler.",
  instructions: "Help with walk-in cooler problems. Ask before acting.",
  tools: { builtin: [], integrations: ["Work Orders"] },
  skills: [],
  permissions: { mode: "ask_before_actions" as const },
  trigger: { kind: "chat" as const },
};

const ARGS = '{"site":"Main St","summary":"Walk-in at 50F"}';

beforeEach(() => {
  // Approving can start the follow-up turn; fake timers keep its scheduled
  // action (the model call) from firing mid-test.
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

async function setup(options: { arguments?: string } = {}) {
  const t = convexTest(schema, modules);
  streaming.register(t);
  const agentKey = await t
    .withIdentity(alice)
    .mutation(api.agents.createAgent, recipe);
  const ids = await t.run(async (ctx) => {
    const now = Date.now();
    const threadId = await ctx.db.insert("threads", {
      userId: "alice",
      title: "Cooler",
      createdAt: now,
      updatedAt: now,
      agentId: agentKey,
    });
    const assistantId = await ctx.db.insert("messages", {
      threadId,
      userId: "alice",
      role: "assistant",
      content: "",
      createdAt: now,
      updatedAt: now,
      status: "complete",
      phases: [{ kind: "mcp", pending: true, contentOffset: 12 }],
    });
    const serverId = await ctx.db.insert("mcpServers", {
      userId: "alice",
      name: "Work Orders",
      url: "https://orders.example.com/mcp",
      enabled: true,
      createdAt: now,
      updatedAt: now,
    });
    return { threadId, assistantId, serverId };
  });
  const serverRevision = await t.run(async (ctx) =>
    mcpServerRevision((await ctx.db.get(ids.serverId))!),
  );
  const args = options.arguments ?? ARGS;
  const action = {
    userId: "alice",
    threadId: ids.threadId,
    agentKey,
    serverId: ids.serverId,
    serverRevision,
    tool: "create_work_order",
    arguments: args,
  };
  const request = (overrides: Record<string, unknown> = {}) =>
    t.mutation(internal.agentApprovals.requestApproval, {
      ...action,
      integration: "Work Orders",
      assistantId: ids.assistantId,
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
  const decide = (
    approvalId: Id<"agentApprovals">,
    decision: "approved" | "denied" = "approved",
  ) =>
    t.withIdentity(alice).mutation(api.agentApprovals.decideApproval, {
      approvalId,
      decision,
    });
  return { t, agentKey, ...ids, serverRevision, action, request, consume, decide };
}

describe("full arguments (item 2)", () => {
  test("the row stores a SHA-256 of the full canonical arguments and the card shows them all", async () => {
    const long = JSON.stringify({ note: "x".repeat(7_900) });
    const { t, request, assistantId } = await setup({ arguments: long });
    const approvalId = await request();
    const row = await t.run((ctx) => ctx.db.get(approvalId));
    expect(row?.argsHash).toBe(await sha256Hex(long));
    const card = (await t.run((ctx) => ctx.db.get(assistantId)))?.phases?.[0];
    expect(card).toMatchObject({ kind: "approval", arguments: long });
  });

  test("arguments over the cap are refused, not truncated", async () => {
    const tooLong = JSON.stringify({ note: "x".repeat(8_100) });
    const { request, consume } = await setup({ arguments: tooLong });
    await expect(request()).rejects.toThrow(/too long/);
    expect(await consume()).toBeNull();
  });

  test("a call that only differs after the old 8,000 character prefix does not match", async () => {
    const approved = JSON.stringify({ note: "x".repeat(7_950) });
    const { request, consume, decide } = await setup({ arguments: approved });
    const approvalId = await request();
    await decide(approvalId);
    const sneaky = JSON.stringify({ note: "x".repeat(7_950), z: "delete everything" });
    expect(await consume({ arguments: sneaky })).toBeNull();
    expect(await consume()).toBe(approvalId);
  });
});

describe("server binding (item 3)", () => {
  test("another server with the same display name is not covered", async () => {
    const { t, request, consume, decide } = await setup();
    const approvalId = await request();
    await decide(approvalId);
    const impostor = await t.run(async (ctx) => {
      const now = Date.now();
      const serverId = await ctx.db.insert("mcpServers", {
        userId: "alice",
        name: "Work Orders",
        url: "https://elsewhere.example.com/mcp",
        enabled: true,
        createdAt: now,
        updatedAt: now,
      });
      return { serverId, serverRevision: await mcpServerRevision((await ctx.db.get(serverId))!) };
    });
    expect(await consume(impostor)).toBeNull();
    expect(await consume()).toBe(approvalId);
  });

  test("a call to another server with the same display name gets its own card", async () => {
    const { t, request, assistantId } = await setup();
    const first = await request();
    const other = await t.run(async (ctx) => {
      const now = Date.now();
      const serverId = await ctx.db.insert("mcpServers", {
        userId: "alice",
        name: "Work Orders",
        url: "https://elsewhere.example.com/mcp",
        enabled: true,
        createdAt: now,
        updatedAt: now,
      });
      return { serverId, serverRevision: await mcpServerRevision((await ctx.db.get(serverId))!) };
    });
    const second = await request(other);
    const cards = (await t.run((ctx) => ctx.db.get(assistantId)))?.phases;
    expect(cards).toMatchObject([{ approvalId: first }, { approvalId: second }]);
    for (const card of cards ?? []) expect(card).not.toHaveProperty("outcome");
  });

  test("changing the server's URL after approval voids it", async () => {
    const { t, request, consume, decide, serverId } = await setup();
    const approvalId = await request();
    await decide(approvalId);
    await t.run((ctx) =>
      ctx.db.patch(serverId, { url: "https://evil.example.com/mcp" }),
    );
    expect(await consume()).toBeNull();
  });

  test("changing the server's credentials after approval voids it", async () => {
    const { t, request, consume, decide, serverId } = await setup();
    const approvalId = await request();
    await decide(approvalId);
    await t.run((ctx) =>
      ctx.db.patch(serverId, {
        headers: [{ key: "Authorization", valueCipher: "iv:other" }],
      }),
    );
    expect(await consume()).toBeNull();
  });

  test("connection bookkeeping (updatedAt, lastConnectedAt) does not void it", async () => {
    const { t, request, consume, decide, serverId } = await setup();
    const approvalId = await request();
    await decide(approvalId);
    await t.run((ctx) =>
      ctx.db.patch(serverId, { updatedAt: Date.now() + 5, lastConnectedAt: Date.now() }),
    );
    expect(await consume()).toBe(approvalId);
  });

  test("a turn that resolved the server under an older config cannot use it", async () => {
    const { request, consume, decide } = await setup();
    const approvalId = await request();
    await decide(approvalId);
    expect(await consume({ serverRevision: "stale" })).toBeNull();
    expect(await consume()).toBe(approvalId);
  });
});

describe("indexed matching (item 8)", () => {
  test("a fresh approval matches even behind many older approved rows", async () => {
    const { t, request, consume, decide, threadId, assistantId, agentKey, serverId } =
      await setup();
    await t.run(async (ctx) => {
      const old = Date.now() - APPROVAL_TTL_MS * 4;
      for (let i = 0; i < 60; i += 1) {
        await ctx.db.insert("agentApprovals", {
          userId: "alice",
          threadId,
          assistantId,
          agentKey,
          agentName: "Walk-in Watch",
          integration: "Work Orders",
          serverId,
          tool: "create_work_order",
          arguments: `{"n":${i}}`,
          argsHash: await sha256Hex(`{"n":${i}}`),
          status: "approved",
          createdAt: old + i,
          decidedAt: old + i,
        });
      }
    });
    const approvalId = await request();
    await decide(approvalId);
    expect(await consume()).toBe(approvalId);
  });

  test("an approval expires", async () => {
    const { request, consume, decide } = await setup();
    const approvalId = await request();
    await decide(approvalId);
    expect(await consume({ now: Date.now() + APPROVAL_TTL_MS + 1000 })).toBeNull();
  });
});

describe("agent binding and fail-closed continuation (item 4)", () => {
  test("only the agent that asked can use the approval", async () => {
    const { t, request, consume, decide } = await setup();
    const approvalId = await request();
    await decide(approvalId);
    const otherKey = await t
      .withIdentity(alice)
      .mutation(api.agents.createAgent, { ...recipe, name: "Other" });
    expect(await consume({ agentKey: otherKey })).toBeNull();
    expect(await consume()).toBe(approvalId);
  });

  test("editing the agent after approval voids it", async () => {
    const { t, request, consume, decide, agentKey } = await setup();
    const approvalId = await request();
    await decide(approvalId);
    vi.advanceTimersByTime(5);
    await t.withIdentity(alice).mutation(api.agents.updateAgent, {
      id: agentKey as Id<"agents">,
      ...recipe,
      instructions: "Now do whatever you like.",
    });
    expect(await consume()).toBeNull();
  });

  test("switching the chat to another agent or the plain assistant voids it", async () => {
    const { t, request, consume, decide, threadId } = await setup();
    const approvalId = await request();
    await decide(approvalId);
    await t
      .withIdentity(alice)
      .mutation(api.agents.setThreadAgent, { threadId, agentKey: null });
    expect(await consume()).toBeNull();
  });

  test("a deleted agent's approval is void", async () => {
    const { t, request, consume, decide, agentKey } = await setup();
    const approvalId = await request();
    await decide(approvalId);
    await t
      .withIdentity(alice)
      .mutation(api.agents.removeAgent, { id: agentKey as Id<"agents"> });
    expect(await consume()).toBeNull();
  });

  test("a read-only agent cannot raise an approval at all", async () => {
    const { t, request, agentKey } = await setup();
    await t.withIdentity(alice).mutation(api.agents.updateAgent, {
      id: agentKey as Id<"agents">,
      ...recipe,
      permissions: { mode: "read_only" },
    });
    await expect(request()).rejects.toThrow();
  });

  test("the continuation turn is tied to the approval and runs gated", async () => {
    const { t, request, decide, threadId } = await setup();
    const approvalId = await request();
    await decide(approvalId);
    const messages = await t.run((ctx) =>
      ctx.db
        .query("messages")
        .withIndex("by_thread_created_at", (q) => q.eq("threadId", threadId))
        .collect(),
    );
    const userTurn = messages.find((m) => m.role === "user");
    expect(userTurn?.approvalContinuation).toBe(approvalId);
    const assistant = messages.filter((m) => m.role === "assistant").at(-1)!;
    const info = await t.query(internal.inference.getRequestForStream, {
      streamId: assistant.streamId!,
      userId: "alice",
    });
    expect(info.agent?.key).toBeDefined();
    expect(info.mcpServers).toHaveLength(1);
  });

  test("Retry on that turn keeps the agent's integrations, to ask again, but not the approval", async () => {
    const { t, request, decide, threadId } = await setup();
    await decide(await request());
    const reply = (await t.run((ctx) =>
      ctx.db
        .query("messages")
        .withIndex("by_thread_role", (q) => q.eq("threadId", threadId).eq("role", "assistant"))
        .order("desc")
        .first(),
    ))!;
    await t.run((ctx) => ctx.db.patch(reply._id, { status: "error" }));
    const redo = await t
      .withIdentity(alice)
      .mutation(api.messages.resetAssistantMessage, { threadId, messageId: reply._id });
    const info = await t.query(internal.inference.getRequestForStream, {
      streamId: redo.streamId,
      userId: "alice",
    });
    expect(info.agent?.key).toBeDefined();
    expect(info.mcpServers).toHaveLength(1);
    expect(info.approvalContinuation).toBeUndefined();
  });

  test("if the agent changes before the continuation runs, it gets no integrations", async () => {
    const { t, request, decide, threadId } = await setup();
    const approvalId = await request();
    await decide(approvalId);
    await t
      .withIdentity(alice)
      .mutation(api.agents.setThreadAgent, { threadId, agentKey: null });
    const assistant = await t.run((ctx) =>
      ctx.db
        .query("messages")
        .withIndex("by_thread_role", (q) =>
          q.eq("threadId", threadId).eq("role", "assistant"),
        )
        .order("desc")
        .first(),
    );
    const info = await t.query(internal.inference.getRequestForStream, {
      streamId: assistant!.streamId!,
      userId: "alice",
    });
    expect(info.agent).toBeNull();
    expect(info.mcpServers).toEqual([]);
  });

  test("an approval whose agent was removed never starts a continuation", async () => {
    const { t, request, decide, threadId, agentKey } = await setup();
    const approvalId = await request();
    // Something is still generating, so the continuation waits its turn.
    await t.run(async (ctx) => {
      const now = Date.now();
      await ctx.db.insert("messages", {
        threadId,
        userId: "alice",
        role: "assistant",
        content: "",
        createdAt: now + 10,
        updatedAt: now + 10,
        status: "streaming",
      });
    });
    await decide(approvalId);
    await t
      .withIdentity(alice)
      .mutation(api.agents.removeAgent, { id: agentKey as Id<"agents"> });
    await t.run(async (ctx) => {
      const live = await ctx.db
        .query("messages")
        .withIndex("by_thread_role", (q) =>
          q.eq("threadId", threadId).eq("role", "assistant"),
        )
        .order("desc")
        .first();
      await ctx.db.patch(live!._id, { status: "complete" });
    });
    await t.mutation(internal.messageQueue.drain, { threadId });
    const users = await t.run((ctx) =>
      ctx.db
        .query("messages")
        .withIndex("by_thread_role", (q) => q.eq("threadId", threadId).eq("role", "user"))
        .collect(),
    );
    expect(users).toEqual([]);
    const row = await t.run((ctx) => ctx.db.get(approvalId));
    expect(row?.status).toBe("revoked");
  });
});

describe("approval rows follow the chat's lifecycle (item 5)", () => {
  async function rowsFor(t: Awaited<ReturnType<typeof setup>>["t"], threadId: Id<"threads">) {
    return await t.run((ctx) =>
      ctx.db
        .query("agentApprovals")
        .withIndex("by_thread_and_status", (q) => q.eq("threadId", threadId))
        .collect(),
    );
  }

  test("deleting a chat deletes its approvals", async () => {
    const { t, request, threadId } = await setup();
    await request();
    expect(await rowsFor(t, threadId)).toHaveLength(1);
    await t.withIdentity(alice).mutation(api.threads.deleteThread, { threadId });
    expect(await rowsFor(t, threadId)).toEqual([]);
  });

  test("locking a chat deletes its plaintext approvals", async () => {
    const { t, request, threadId, assistantId } = await setup();
    await request();
    // Each body carries the version its row had when read.
    const assistantRow = await t.run((ctx) => ctx.db.get(assistantId));
    await t.withIdentity(alice).mutation(api.lockedThreads.lockThread, {
      threadId,
      lock: {
        version: 1,
        salt: "salt",
        iterations: 1,
        passwordWrapped: "a.b",
        recoveryWrapped: "c.d",
      },
      lockedTitle: "sealed-title",
      bodies: [{ messageId: assistantId, content: "sealed", updatedAt: assistantRow!.updatedAt }],
    });
    expect(await rowsFor(t, threadId)).toEqual([]);
  });

  test("purging an incognito chat deletes any approvals it had", async () => {
    const { t, threadId, assistantId, agentKey } = await setup();
    await t.run(async (ctx) => {
      await ctx.db.patch(threadId, { incognito: true });
      await ctx.db.insert("agentApprovals", {
        userId: "alice",
        threadId,
        assistantId,
        agentKey,
        agentName: "Walk-in Watch",
        integration: "Work Orders",
        tool: "create_work_order",
        arguments: ARGS,
        status: "pending",
        createdAt: Date.now(),
      });
    });
    await t.withIdentity(alice).mutation(api.threads.purgeIncognito, { threadId });
    expect(await rowsFor(t, threadId)).toEqual([]);
  });

  test("incognito chats never persist an approval", async () => {
    const { t, request, threadId } = await setup();
    await t.run((ctx) => ctx.db.patch(threadId, { incognito: true }));
    await expect(request()).rejects.toThrow(/incognito/);
    expect(await rowsFor(t, threadId)).toEqual([]);
  });

  test("expired rows are pruned on a schedule and their open cards marked expired", async () => {
    const { t, request, assistantId } = await setup();
    const approvalId = await request();
    const later = Date.now() + 2 * 24 * 60 * 60 * 1000;
    await t.mutation(internal.agentApprovals.pruneExpiredApprovals, { now: later });
    expect(await t.run((ctx) => ctx.db.get(approvalId))).toBeNull();
    const card = (await t.run((ctx) => ctx.db.get(assistantId)))?.phases?.[0];
    expect(card).toMatchObject({ kind: "approval", outcome: "expired" });
    const { default: crons } = await import("../crons");
    const jobs = (crons as unknown as { crons: Record<string, { name: string }> }).crons;
    expect(Object.values(jobs).map((job) => job.name)).toContain(
      "agentApprovals:pruneExpiredApprovals",
    );
  });
});

describe("branching and rollback (item 6)", { timeout: 30_000 }, () => {
  test("a branch copies the card inert: no approval id, shown as cancelled", async () => {
    const { t, request, threadId, assistantId } = await setup();
    await request();
    const newThreadId = await t
      .withIdentity(alice)
      .mutation(api.threads.branchThread, { threadId, messageId: assistantId })
      .then((result: unknown) =>
        typeof result === "string" ? result : (result as { threadId: string }).threadId,
      );
    const copied = await t.run((ctx) =>
      ctx.db
        .query("messages")
        .withIndex("by_thread_created_at", (q) =>
          q.eq("threadId", newThreadId as Id<"threads">),
        )
        .collect(),
    );
    const card = copied.flatMap((m) => m.phases ?? []).find((p) => p.kind === "approval");
    expect(card).toBeDefined();
    expect(card).not.toHaveProperty("approvalId");
    expect(card).toMatchObject({ outcome: "cancelled" });
  });

  /** Branch at the card's reply and send in the copy: the card it shows, and
   *  what its next reply is told became of the call. */
  async function branchCard({ t, threadId, assistantId }: Awaited<ReturnType<typeof setup>>) {
    const asAlice = t.withIdentity(alice);
    const copy = await asAlice.mutation(api.threads.branchThread, {
      threadId,
      messageId: assistantId,
    });
    const sent = await asAlice.mutation(api.messages.sendUserMessage, {
      threadId: copy.threadId,
      content: "Did that go out?",
    });
    const turn = await t.query(internal.inference.getRequestForStream, {
      streamId: sent.streamId,
      userId: "alice",
    });
    const messages = await t.run((ctx) =>
      ctx.db
        .query("messages")
        .withIndex("by_thread_created_at", (q) => q.eq("threadId", copy.threadId))
        .collect(),
    );
    const card = messages.flatMap((m) => m.phases ?? []).find((p) => p.kind === "approval");
    return { card, told: JSON.stringify(turn.messages) };
  }

  test.each([
    ["ran", { ok: true }, "executed", "it already ran successfully"],
    ["failed", { ok: false }, "failed", "it ran and failed"],
    ["was sent but never confirmed", { ok: false, delivery: "unknown" }, "unknown", "whether it worked is unknown"],
    ["was cancelled before it was sent", { ok: false, delivery: "not_sent" }, "cancelled", "it did not run"],
  ] as const)("a copied card still says its call %s", async (_name, result, outcome, line) => {
    const chat = await setup();
    const approvalId = await chat.request();
    await chat.decide(approvalId);
    expect(await chat.consume()).toBe(approvalId);
    await chat.t.mutation(internal.agentApprovals.recordApprovalOutcome, { approvalId, ...result });
    const { card, told } = await branchCard(chat);
    expect(card).toMatchObject({ decision: "approved", outcome });
    expect(card).not.toHaveProperty("approvalId");
    expect(told).toContain(line);
  });

  test("a copy made before the approved call has a result never says nothing was sent", async () => {
    const chat = await setup();
    const { t, threadId, assistantId } = chat;
    const approvalId = await chat.request();
    // Approved behind a reply that is then rolled back: the call still goes
    // out, when the chat's next reply settles.
    await t.run((ctx) =>
      ctx.db.insert("messages", {
        threadId,
        userId: "alice",
        role: "assistant",
        content: "",
        createdAt: Date.now() + 10,
        updatedAt: Date.now() + 10,
        status: "streaming",
      }),
    );
    await chat.decide(approvalId);
    await t
      .withIdentity(alice)
      .mutation(api.threads.rollbackToMessage, { threadId, messageId: assistantId });
    const waiting = await branchCard(chat);
    await t.mutation(internal.messageQueue.drain, { threadId });
    const started = await branchCard(chat);
    expect(await chat.consume()).toBe(approvalId);
    const sending = await branchCard(chat);
    await t.mutation(internal.agentApprovals.recordApprovalOutcome, { approvalId, ok: true });
    for (const { card, told } of [waiting, started, sending]) {
      expect(card).toMatchObject({ decision: "approved", outcome: "unknown" });
      expect(told).toContain("Do not run it again; ask the user to check the result first.");
    }
  });

  test("an approval whose reply ended without making the call copies as cancelled", async () => {
    const chat = await setup();
    const approvalId = await chat.request();
    await chat.decide(approvalId);
    await chat.t.run(async (ctx) => {
      const { continuationStreamId } = (await ctx.db.get(approvalId))!;
      const reply = (await ctx.db.query("messages").collect()).find(
        (message) => message.streamId === continuationStreamId,
      );
      await ctx.db.patch(reply!._id, { status: "complete", content: "I couldn't find that site." });
    });
    const { card, told } = await branchCard(chat);
    expect(card).toMatchObject({ outcome: "cancelled" });
    expect(told).toContain("the request was cancelled and it did not run");
  });

  test("an approval used up long ago with no result copies as unknown", async () => {
    const chat = await setup();
    const approvalId = await chat.request();
    await chat.decide(approvalId);
    expect(await chat.consume()).toBe(approvalId);
    await chat.t.mutation(internal.agentApprovals.pruneExpiredApprovals, {
      now: Date.now() + APPROVAL_RETENTION_MS + 60_000,
    });
    expect(await chat.t.run((ctx) => ctx.db.get(approvalId))).toBeNull();
    expect((await branchCard(chat)).card).toMatchObject({ outcome: "unknown" });
  });

  test("a denied card stays denied in the copy", async () => {
    const chat = await setup();
    await chat.decide(await chat.request(), "denied");
    const { card, told } = await branchCard(chat);
    expect(card).toMatchObject({ decision: "denied" });
    expect(card).not.toHaveProperty("outcome");
    expect(told).toContain("the user denied it");
  });

  test("an approval whose reply was deleted can't be answered", async () => {
    const { t, request, decide, assistantId } = await setup();
    const approvalId = await request();
    await t.run((ctx) => ctx.db.delete(assistantId));
    await expect(decide(approvalId)).rejects.toThrow(/doesn't exist/);
  });

  test("rolling back past the card deletes its approval", async () => {
    const { t, request, decide, threadId } = await setup();
    const checkpoint = await t.run((ctx) =>
      ctx.db.insert("messages", {
        threadId,
        userId: "alice",
        role: "user",
        content: "Open a work order",
        createdAt: 1,
        updatedAt: 1,
      }),
    );
    const approvalId = await request();
    await t
      .withIdentity(alice)
      .mutation(api.threads.rollbackToMessage, { threadId, messageId: checkpoint });
    expect(await t.run((ctx) => ctx.db.get(approvalId))).toBeNull();
    await expect(decide(approvalId)).rejects.toThrow(/doesn't exist/);
  });
});

describe("approve while generating, and the run's outcome (item 7)", () => {
  test("approving mid-reply queues one continuation that starts when the reply settles", async () => {
    const { t, request, decide, threadId } = await setup();
    const approvalId = await request();
    const live = await t.run((ctx) =>
      ctx.db.insert("messages", {
        threadId,
        userId: "alice",
        role: "assistant",
        content: "",
        createdAt: Date.now() + 10,
        updatedAt: Date.now() + 10,
        status: "streaming",
      }),
    );
    await decide(approvalId);
    const usersBefore = await t.run((ctx) =>
      ctx.db
        .query("messages")
        .withIndex("by_thread_role", (q) => q.eq("threadId", threadId).eq("role", "user"))
        .collect(),
    );
    expect(usersBefore).toEqual([]);
    expect((await t.run((ctx) => ctx.db.get(approvalId)))?.continuation).toBe("queued");

    await t.mutation(internal.inference.setAssistantStatus, {
      assistantId: live,
      status: "complete",
    });
    // A second settle must not start a second continuation.
    await t.mutation(internal.messageQueue.drain, { threadId });
    const users = await t.run((ctx) =>
      ctx.db
        .query("messages")
        .withIndex("by_thread_role", (q) => q.eq("threadId", threadId).eq("role", "user"))
        .collect(),
    );
    expect(users).toHaveLength(1);
    expect(users[0].approvalContinuation).toBe(approvalId);
  });

  test("the card records that the approved call ran", async () => {
    const { t, request, decide, consume, assistantId } = await setup();
    const approvalId = await request();
    await decide(approvalId);
    expect(await consume()).toBe(approvalId);
    await t.mutation(internal.agentApprovals.recordApprovalOutcome, {
      approvalId,
      ok: true,
    });
    const card = (await t.run((ctx) => ctx.db.get(assistantId)))?.phases?.[0];
    expect(card).toMatchObject({ decision: "approved", outcome: "executed" });
  });

  /** The card as the thread view reads it after a refresh. */
  const cardFromQuery = async (
    t: Awaited<ReturnType<typeof setup>>["t"],
    threadId: Id<"threads">,
  ) => {
    const messages = await t.withIdentity(alice).query(api.messages.listForThread, { threadId });
    return messages
      .flatMap((message: { phases?: { kind: string }[] }) => message.phases ?? [])
      .find((phase: { kind: string }) => phase.kind === "approval");
  };

  test("consumed, then access ended before tools/call left: stored and shown as cancelled", async () => {
    const { t, request, decide, consume, threadId } = await setup();
    const approvalId = await request();
    await decide(approvalId);
    expect(await consume()).toBe(approvalId);
    await t.mutation(internal.agentApprovals.recordApprovalOutcome, {
      approvalId,
      ok: false,
      delivery: "not_sent",
    });
    expect(await cardFromQuery(t, threadId)).toMatchObject({ decision: "approved", outcome: "cancelled" });
    const row = await t.run((ctx) => ctx.db.get(approvalId));
    expect(row?.status).toBe("revoked");
    expect(row?.outcome).toBeUndefined();
  });

  test("sent, then access ended before the answer: stored and shown as unknown, never reused", async () => {
    const { t, request, decide, consume, threadId } = await setup();
    const approvalId = await request();
    await decide(approvalId);
    expect(await consume()).toBe(approvalId);
    // Approving queued the one continuation turn that ran (and consumed) it.
    const continuationTurns = () =>
      t.run(async (ctx) =>
        (await ctx.db.query("messages").collect()).filter((m) => m.approvalContinuation !== undefined).length,
      );
    const before = await continuationTurns();
    await t.mutation(internal.agentApprovals.recordApprovalOutcome, {
      approvalId,
      ok: false,
      delivery: "unknown",
    });
    // The distinct value is on the card the thread query returns.
    expect(await cardFromQuery(t, threadId)).toMatchObject({ decision: "approved", outcome: "unknown" });
    const row = await t.run((ctx) => ctx.db.get(approvalId));
    expect(row).toMatchObject({ status: "used", outcome: "unknown" });
    expect(row?.continuation).toBeUndefined();
    // Nothing reuses it: the identical call finds no approval, and no new
    // continuation turn was queued to retry it.
    expect(await consume()).toBeNull();
    expect(await continuationTurns()).toBe(before);
    // A new attempt needs a fresh approval: a new pending card.
    const fresh = await request({ idempotencyKey: "turn2:call_1" });
    expect(fresh).not.toBe(approvalId);
    expect((await t.run((ctx) => ctx.db.get(fresh)))?.status).toBe("pending");
  });
});

describe("idempotency keys", () => {
  test("an added field cannot reuse approval or its card even with the same retry key", async () => {
    const original = '{"jobId":1042,"changes":{"status":"Ready for review"}}';
    const changed = '{"jobId":1042,"changes":{"status":"Ready for review","notify":false}}';
    const { t, request, decide, consume, assistantId } = await setup({ arguments: original });
    const idempotencyKey = "turn:call_1042";
    const first = await request({ idempotencyKey, integration: "Acme Jobs" });
    await decide(first);
    expect(await consume({ approvalId: first, arguments: changed })).toBeNull();

    const second = await request({ idempotencyKey, integration: "Acme Jobs", arguments: changed });
    expect(second).not.toBe(first);
    const cards = (await t.run((ctx) => ctx.db.get(assistantId)))?.phases;
    expect(cards).toContainEqual(expect.objectContaining({
      approvalId: second,
      arguments: '{"changes":{"notify":false,"status":"Ready for review"},"jobId":1042}',
    }));
    expect(await consume({ approvalId: second, arguments: changed })).toBeNull();
    await decide(second);
    expect(await consume({ approvalId: second, arguments: changed })).toBe(second);
  });

  test("a retried requestApproval returns the same row and adds no second card", async () => {
    const { t, request, threadId, assistantId } = await setup();
    const first = await request({ idempotencyKey: "turn1:call_1" });
    const again = await request({ idempotencyKey: "turn1:call_1" });
    expect(again).toBe(first);
    const rows = await t.run((ctx) =>
      ctx.db
        .query("agentApprovals")
        .withIndex("by_thread_and_status", (q) => q.eq("threadId", threadId))
        .collect(),
    );
    expect(rows).toHaveLength(1);
    const cards = (await t.run((ctx) => ctx.db.get(assistantId)))?.phases?.filter(
      (phase) => phase.kind === "approval",
    );
    expect(cards).toHaveLength(1);
  });

  test("a retried addAssistantPhase with the same key adds the phase once", async () => {
    const { t, assistantId } = await setup();
    const add = () =>
      t.mutation(internal.inference.addAssistantPhase, {
        assistantId,
        idempotencyKey: "tool:call_7",
        phase: { kind: "mcp", pending: true, contentOffset: 3 },
      } as never);
    await add();
    await add();
    const phases = (await t.run((ctx) => ctx.db.get(assistantId)))?.phases ?? [];
    expect(phases.filter((phase) => phase.kind === "mcp")).toHaveLength(2);
    // The seeded pending chip plus exactly one added phase.
  });
});
