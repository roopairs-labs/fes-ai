/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { PAID_PRODUCT_IDS } from "../inference/billing";
import schema from "../schema";
import { reopenTurn } from "../threadCompaction";
import { seedBillingWorkspace } from "../../tests/fixtures/autumn";

/* The model is paid for every chat summary it writes. The person is charged for
   it once, from the plan first and from extra usage for the rest. */

const modules = import.meta.glob("/convex/**/*.ts");
const SUMMARY_COST = 0.02;

/** What bob has left at Autumn, and the keys it took a charge for. */
let left = { usage: 5, extra_usage: 5 };
let taken = new Set<string>();
/** Whether Autumn refuses charges on extra usage for now. */
let refusesExtra = false;
/** Runs when Autumn is asked for a charge. */
let onTrack = async () => {};

const summaryReply = () =>
  Response.json({
    id: "gen-1",
    object: "chat.completion",
    created: 1,
    model: "test/model",
    choices: [{ index: 0, message: { role: "assistant", content: "The walk-in is at 50F." }, finish_reason: "stop" }],
    usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110, cost: SUMMARY_COST },
  });

async function autumnApi(path: string, request: Request): Promise<Response> {
  if (path === "/v1/check") return Response.json({ allowed: true });
  if (path !== "/v1/track") {
    return Response.json({
      id: "bob",
      products: [{ id: PAID_PRODUCT_IDS[0], status: "active" }],
      features: { usage: { balance: left.usage }, extra_usage: { balance: left.extra_usage } },
    });
  }
  await onTrack();
  const body = (await request.json()) as { feature_id: string; value: number; idempotency_key: string };
  const pool = body.feature_id === "extra_usage" ? "extra_usage" : "usage";
  if (refusesExtra && pool === "extra_usage") {
    return Response.json({ message: "unavailable", code: "unavailable" }, { status: 503 });
  }
  if (taken.has(body.idempotency_key)) {
    return Response.json({ message: "already used", code: "duplicate_idempotency_key" }, { status: 409 });
  }
  taken.add(body.idempotency_key);
  left[pool] -= body.value;
  return Response.json({ id: "event", code: "event_received" });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.stubEnv("FES_ACCESS_MODE", "public");
  vi.stubEnv("AUTUMN_SECRET_KEY", "test-placeholder");
  vi.stubEnv("FES_WORKSPACE_BILLING", "on");
  vi.stubEnv("OPENROUTER_API_KEY", "test-placeholder");
  left = { usage: 5, extra_usage: 5 };
  taken = new Set();
  refusesExtra = false;
  onTrack = async () => {};
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const { host, pathname } = new URL(request.url);
    if (host === "openrouter.ai") return summaryReply();
    if (host === "api.useautumn.com") return await autumnApi(pathname, request);
    throw new Error(`no answer for ${host}`);
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const setup = () => convexTest(schema, modules);
type T = ReturnType<typeof setup>;

const ledger = (t: T) => t.run((ctx) => ctx.db.query("usageCharges").collect());

/** Summarizes a chat of bob's. */
async function summarize(t: T): Promise<Id<"threads">> {
  const threadId = await t.run(async (ctx) => {
    await seedBillingWorkspace(ctx, "bob");
    const now = Date.now();
    const id = await ctx.db.insert("threads", {
      userId: "bob",
      title: "Walk-in cooler",
      titleStatus: "ready",
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.insert("messages", {
      threadId: id,
      userId: "bob",
      role: "user",
      content: "The walk-in reads 50F.",
      createdAt: now,
      updatedAt: now,
    });
    return id;
  });
  await writeSummary(t, threadId);
  return threadId;
}

async function writeSummary(t: T, threadId: Id<"threads">) {
  const startedAt = Date.now();
  const billingWorkspaceId = await t.run(async (ctx) => {
    await ctx.db.patch(threadId, { compactionStatus: "compacting", compactionUpdatedAt: startedAt });
    return (await ctx.db.query("workspaces").first())!._id;
  });
  await t.action(internal.compaction.runCompaction, { threadId, customerId: "bob", startedAt, billingWorkspaceId });
}

/** Asks again for the reply to the chat's last message, which its summary no longer covers then. */
async function askAgain(t: T, threadId: Id<"threads">) {
  await t.run(async (ctx) => {
    const thread = await ctx.db.get(threadId);
    const last = await ctx.db
      .query("messages")
      .withIndex("by_thread_created_at", (q) => q.eq("threadId", threadId))
      .order("desc")
      .first();
    await reopenTurn(ctx, thread!, last!);
  });
}

describe("a chat summary", () => {
  test("is on the books before Autumn is asked for it, and charged once", async () => {
    const t = setup();
    const whenAsked: unknown[] = [];
    onTrack = async () => void whenAsked.push(...(await ledger(t)).map((row) => row.status));
    const threadId = await summarize(t);
    expect(whenAsked).toEqual(["pending"]);
    expect(await ledger(t)).toMatchObject([{ status: "settled", source: "compaction", amount: SUMMARY_COST }]);
    expect(5 - left.usage).toBeCloseTo(SUMMARY_COST, 9);
    expect(await t.run((ctx) => ctx.db.get(threadId))).toMatchObject({ compactionStatus: "ready" });
  });

  test("is charged again when a retry leads to a second one up to the same message", async () => {
    const t = setup();
    const threadId = await summarize(t);
    vi.setSystemTime(Date.now() + 60_000);
    await askAgain(t, threadId);
    await writeSummary(t, threadId);
    const { compactionMarkers, compactionUsage } = (await t.run((ctx) => ctx.db.get(threadId)))!;
    expect(new Set(compactionMarkers?.map((marker) => marker.messageId)).size).toBe(1);
    expect(compactionUsage).toHaveLength(2);
    expect(await ledger(t)).toMatchObject([{ status: "settled" }, { status: "settled" }]);
    expect(5 - left.usage).toBeCloseTo(2 * SUMMARY_COST, 9);
  });

  test("shows how much of it came out of extra usage", async () => {
    left.usage = 0.005;
    const t = setup();
    const threadId = await summarize(t);
    const [entry] = (await t.run((ctx) => ctx.db.get(threadId)))?.compactionUsage ?? [];
    expect(entry).toMatchObject({ cost: SUMMARY_COST, extraCost: expect.closeTo(0.015, 9) });
  });

  test("takes only the rest from extra usage when it is sent again", async () => {
    left.usage = 0.005;
    refusesExtra = true;
    const t = setup();
    const threadId = await summarize(t);
    expect(await ledger(t)).toMatchObject([{ status: "pending" }]);
    expect(await t.run((ctx) => ctx.db.get(threadId))).toMatchObject({ compactionStatus: "ready" });

    refusesExtra = false;
    vi.setSystemTime(Date.now() + 60_000);
    await t.action(internal.usageLedger.sweepPendingCharges, {});
    expect(await ledger(t)).toMatchObject([{ status: "settled" }]);
    expect(left.usage).toBeCloseTo(0, 9);
    expect(left.extra_usage).toBeCloseTo(4.985, 9);
  });
});
