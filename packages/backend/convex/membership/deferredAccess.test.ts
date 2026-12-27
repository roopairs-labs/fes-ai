/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { mcpServerRevision } from "../agentKit/binding";
import schema from "../schema";
import { ACCESS_ENDED_NOTICE } from "./guard";

/* Deferred work re-checks access when it runs, not only when it was
   scheduled. A chat turn and an approved agent action can start minutes
   (an approval, up to 30) after the request, and the person may have lost
   their seat in between. Plain session tokens: no email or name claims. */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const plain = (subject: string) => ({
  subject,
  issuer: ISSUER,
  tokenIdentifier: `${ISSUER}|${subject}`,
});
const BOB = plain("bob");
// Fake, split so the secret scan doesn't read it as a real key.
const DEPLOYMENT_KEY = "sk-or-" + "test-deployment";

function setup() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  return t;
}
type T = ReturnType<typeof setup>;

async function seatBob(t: T) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const workspaceId = await ctx.db.insert("workspaces", {
      name: "Acme HVAC",
      ownerUserId: "bob",
      createdAt: now,
      kind: "company",
    });
    return await ctx.db.insert("memberships", {
      workspaceId,
      userId: "bob",
      email: "bob@acme.test",
      role: "owner",
      status: "active",
      createdAt: now,
      updatedAt: now,
    });
  });
}

const removeSeat = (t: T, seat: Id<"memberships">) =>
  t.run((ctx) => ctx.db.patch(seat, { status: "removed", updatedAt: Date.now() }));

const CHAT_COMPLETIONS = "https://openrouter.ai/api/v1/chat/completions";

/** Every outbound request, so a test can pick out the chat turn's own. */
function recordFetches() {
  const fetch = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
    new Response("unexpected network call", { status: 500 }),
  );
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

/** The streamed chat-turn requests (titles are non-streaming calls). */
function chatTurnRequests(fetch: ReturnType<typeof recordFetches>) {
  return fetch.mock.calls.filter(([input, init]) => {
    if (String(input) !== CHAT_COMPLETIONS) return false;
    const body = JSON.parse(String(init?.body ?? "{}")) as { stream?: boolean };
    return body.stream === true;
  });
}

async function lastAssistant(t: T) {
  return await t.run(async (ctx) =>
    (await ctx.db.query("messages").collect()).filter((m) => m.role === "assistant").at(-1),
  );
}

/**
 * Runs the scheduled turn and its follow-ups with explicit clock steps
 * instead of vi.runAllTimers, which kept firing the turn's self-rescheduling
 * 400 ms stop poll on every pump. Steps run inside convex-test's pump
 * callback, so timer callbacks keep its context. The clock moves at most
 * `maxFakeMs` (default: not at all, only timers already due run).
 */
async function settleTurn(t: T, { maxFakeMs = 0, stepMs = 20 } = {}) {
  let budget = maxFakeMs;
  await t.finishAllScheduledFunctions(() => {
    const step = Math.min(stepMs, budget);
    budget -= step;
    vi.advanceTimersByTime(step);
  });
}

// Load the turn's module graph once, outside any timer pump: convex-test's
// pumps are MessageChannel turns, far quicker than a cold module load on a
// busy parallel run, so a cold first turn could exhaust their 10,000 cap.
beforeAll(async () => {
  const entries = ["/convex/messages.ts", "/convex/inference.ts", "/convex/membership/turnAccess.ts"];
  await Promise.all(entries.map((path) => modules[path]!()));
}, 120_000);

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("FES_ACCESS_MODE", "invite_only");
  vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", "user_david");
  vi.stubEnv("OPENROUTER_API_KEY", DEPLOYMENT_KEY);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("stillAllowed", () => {
  test("invite_only: an active seat or a platform admin passes; a removed seat fails", async () => {
    const t = setup();
    const seat = await seatBob(t);
    const check = (userId: string) =>
      t.query(internal.membership.turnAccess.stillAllowed, { userId });
    expect(await check("bob")).toBe(true);
    expect(await check("user_david")).toBe(true);
    expect(await check("zed")).toBe(false);
    await removeSeat(t, seat);
    expect(await check("bob")).toBe(false);
  });

  test("public mode lets any signed-in user through", async () => {
    vi.stubEnv("FES_ACCESS_MODE", "public");
    const t = setup();
    expect(await t.query(internal.membership.turnAccess.stillAllowed, { userId: "zed" })).toBe(true);
  });
});

describe("scheduled chat turn", () => {
  test("a member removed after scheduling gets no model call and no tool calls", async () => {
    const t = setup();
    const seat = await seatBob(t);
    await t.withIdentity(BOB).mutation(api.messages.sendUserMessage, { content: "check the walk-in" });
    await removeSeat(t, seat);
    const fetch = recordFetches();

    await settleTurn(t);

    expect(chatTurnRequests(fetch)).toHaveLength(0);
    // Nothing else either: no title call, no tool or memory traffic.
    expect(fetch).not.toHaveBeenCalled();
    const reply = await lastAssistant(t);
    expect(reply).toMatchObject({ status: "complete", content: ACCESS_ENDED_NOTICE });
    expect((reply?.phases ?? []).some((phase) => phase.kind === "mcp")).toBe(false);
  });

  test("public mode: a user without a seat still gets their turn", async () => {
    vi.stubEnv("FES_ACCESS_MODE", "public");
    const t = setup();
    await t.withIdentity(plain("zed")).mutation(api.messages.sendUserMessage, { content: "hi" });
    const fetch = recordFetches();

    // The refused model request is retried with backoff: let the clock run.
    await settleTurn(t, { maxFakeMs: Infinity, stepMs: 1_000 });

    // The turn went on to the model (which our fake network refuses).
    expect(chatTurnRequests(fetch).length).toBeGreaterThan(0);
    expect((await lastAssistant(t))?.content).not.toBe(ACCESS_ENDED_NOTICE);
  });

  test("endTurnIfAccessLost leaves an allowed turn alone", async () => {
    const t = setup();
    await seatBob(t);
    await t.withIdentity(BOB).mutation(api.messages.sendUserMessage, { content: "hi" });
    const reply = await lastAssistant(t);
    const allowed = await t.mutation(internal.membership.turnAccess.endTurnIfAccessLost, {
      streamId: reply!.streamId!,
      userId: "bob",
    });
    expect(allowed).toBe(true);
    expect((await lastAssistant(t))?.status).toBe(reply?.status);
  });
});

describe("approval consumption", () => {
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

  async function approved(t: T, opts: { running?: boolean } = {}) {
    const agentKey = await t.withIdentity(BOB).mutation(api.agents.createAgent, recipe);
    const ids = await t.run(async (ctx) => {
      const now = Date.now();
      const threadId = await ctx.db.insert("threads", {
        userId: "bob",
        title: "Cooler",
        createdAt: now,
        updatedAt: now,
        agentId: agentKey,
      });
      const assistantId = await ctx.db.insert("messages", {
        threadId,
        userId: "bob",
        role: "assistant",
        content: "",
        createdAt: now,
        updatedAt: now,
        status: opts.running ? "streaming" : "complete",
        phases: [{ kind: "mcp", pending: true, contentOffset: 0 }],
      });
      const serverId = await ctx.db.insert("mcpServers", {
        userId: "bob",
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
    const action = {
      userId: "bob",
      threadId: ids.threadId,
      agentKey,
      serverId: ids.serverId,
      serverRevision,
      tool: "create_work_order",
      arguments: ARGS,
    };
    const approvalId = (await t.mutation(internal.agentApprovals.requestApproval, {
      ...action,
      integration: "Work Orders",
      assistantId: ids.assistantId,
    })) as Id<"agentApprovals">;
    await t.withIdentity(BOB).mutation(api.agentApprovals.decideApproval, {
      approvalId,
      decision: "approved",
    });
    return { ...ids, action, approvalId };
  }

  test("a member removed after approving cannot consume the approval", async () => {
    const t = setup();
    const seat = await seatBob(t);
    const { action, approvalId } = await approved(t, { running: true });
    await removeSeat(t, seat);
    // Distinct from "no approval", so the gate never raises a new card.
    expect(await t.mutation(internal.agentApprovals.consumeApproval, { ...action, approvalId })).toEqual({
      accessDenied: true,
    });
    const row = await t.run((ctx) => ctx.db.get(approvalId));
    expect(row?.status).not.toBe("used");
  });

  test("requestApproval refuses a removed member inside its own transaction", async () => {
    const t = setup();
    const seat = await seatBob(t);
    const { action, assistantId, approvalId } = await approved(t, { running: true });
    await removeSeat(t, seat);
    const error = await t
      .mutation(internal.agentApprovals.requestApproval, {
        ...action,
        arguments: '{"site":"Elm St"}',
        integration: "Work Orders",
        assistantId,
      })
      .then(
        () => null,
        (caught: { data?: { code?: string } }) => caught.data?.code,
      );
    expect(error).toBe("NOT_A_MEMBER");
    const rows = await t.run((ctx) => ctx.db.query("agentApprovals").collect());
    expect(rows.map((row) => row._id)).toEqual([approvalId]);
  });

  test("the queued continuation never starts once the seat is gone", async () => {
    const t = setup();
    const seat = await seatBob(t);
    const { threadId, assistantId, approvalId } = await approved(t, { running: true });
    await removeSeat(t, seat);
    // The running reply settles, which would normally start the continuation.
    await t.mutation(internal.inference.setAssistantStatus, { assistantId, status: "complete" });
    const messages = await t.run((ctx) =>
      ctx.db
        .query("messages")
        .withIndex("by_thread_created_at", (q) => q.eq("threadId", threadId))
        .collect(),
    );
    expect(messages).toHaveLength(1);
    const row = await t.run((ctx) => ctx.db.get(approvalId));
    expect(row?.continuation).toBeUndefined();
    expect(row?.status).toBe("revoked");
  });

  test("still a member: the approval is consumed once", async () => {
    const t = setup();
    await seatBob(t);
    const { action, approvalId } = await approved(t, { running: true });
    expect(await t.mutation(internal.agentApprovals.consumeApproval, { ...action, approvalId })).toBe(approvalId);
    expect(await t.mutation(internal.agentApprovals.consumeApproval, { ...action, approvalId })).toBeNull();
  });

  test("public mode: consumption works without a seat", async () => {
    vi.stubEnv("FES_ACCESS_MODE", "public");
    const t = setup();
    const { action, approvalId } = await approved(t, { running: true });
    expect(await t.mutation(internal.agentApprovals.consumeApproval, { ...action, approvalId })).toBe(approvalId);
  });
});
