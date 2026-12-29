/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { internal } from "../_generated/api";
import schema from "../schema";
import { sendCharge } from "../usageLedger";
import { createReplyBilling, usesSharedReplyBalance } from "./replyHolds";

const modules = import.meta.glob("/convex/**/*.ts");
type Pool = "usage" | "extra_usage" | "messages";
const settings = { shared: true, isPaid: true, unmetered: false };
const customerId = "example-customer";

let balance: Record<Pool, number>;
let holds: Map<string, { pool: Pool; amount: number }>;
let confirmed: Set<string>;
let requests: string[];
let checkStatus: number;
let loseConfirmation: boolean;

beforeEach(() => {
  vi.stubEnv("AUTUMN_SECRET_KEY", "fixture-only");
  balance = { usage: 1, extra_usage: 0, messages: 1 };
  holds = new Map();
  confirmed = new Set();
  requests = [];
  checkStatus = 200;
  loseConfirmation = false;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const { hostname, pathname } = new URL(request.url);
    if (hostname !== "api.useautumn.com") throw new Error("Unexpected fixture host");
    requests.push(pathname);
    if (request.method === "GET") {
      return Response.json({ id: customerId, features: Object.fromEntries(
        Object.entries(balance).map(([pool, amount]) => [pool, { balance: amount }]),
      ) });
    }
    const body = await request.json();
    if (pathname === "/v1/check") {
      const pool: Pool = body.feature_id === "ai_cost" ? "usage" : body.feature_id;
      const amount: number = body.required_balance;
      const allowed = balance[pool] >= amount;
      if (allowed) {
        balance[pool] -= amount;
        holds.set(body.lock.lock_id, { pool, amount });
      }
      return Response.json({ allowed }, { status: checkStatus });
    }
    if (pathname === "/v1/balances.finalize") {
      const key = request.headers.get("idempotency-key");
      if (key && confirmed.has(key)) {
        return Response.json({ code: "duplicate_idempotency_key" }, { status: 409 });
      }
      const hold = holds.get(body.lock_id);
      if (!hold) throw new Error("Unexpected fixture lock");
      balance[hold.pool] += hold.amount - (body.override_value ?? 0);
      holds.delete(body.lock_id);
      if (key) confirmed.add(key);
      if (loseConfirmation && body.action === "confirm") return Response.json({}, { status: 503 });
      return Response.json({ success: true });
    }
    if (pathname === "/v1/track") {
      const pool: Pool = body.feature_id === "ai_cost" ? "usage" : body.feature_id;
      balance[pool] -= body.value;
      return Response.json({ code: "event_received" });
    }
    throw new Error("Unexpected billing request");
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function book(reply: ReturnType<typeof createReplyBilling>, amount: number) {
  return reply.book({ idempotencyKey: "first-reply", feature: "ai_cost", amount, source: "locked_turn" });
}

test("only one reply can reserve the last cent", async () => {
  balance.usage = 0.01;
  const t = convexTest(schema, modules);
  await t.action(async (ctx) => {
    const first = createReplyBilling(ctx, customerId, settings);
    const second = createReplyBilling(ctx, customerId, settings);
    const results = await Promise.all([first.reserve(), second.reserve()]);
    expect(results.filter((result) => result === null)).toHaveLength(1);
    expect(results).toContainEqual({ message: "__AUTUMN_GATE__:usage", status: 402 });
    const charge = await book(results[0] === null ? first : second, 0.01);
    expect(charge).not.toBeNull();
    await sendCharge(ctx, charge!);
    expect(await second.reserve()).toMatchObject({ status: 402 });
  });
  expect(balance.usage).toBe(0);
  expect(holds.size).toBe(0);
  expect(requests).not.toContain("/v1/track");
});

test("stopping after a priced step only commits the reported partial cost", async () => {
  const t = convexTest(schema, modules);
  await t.action(async (ctx) => {
    const reply = createReplyBilling(ctx, customerId, settings);
    expect(await reply.reserve()).toBeNull();
    const charge = await book(reply, 0.004);
    await reply.release();
    expect(holds.size).toBe(1);
    await sendCharge(ctx, charge!);
  });
  expect(balance.usage).toBeCloseTo(0.996, 9);
  expect(requests).not.toContain("/v1/track");
});

test("an abandoned reply returns an unused free message", async () => {
  const t = convexTest(schema, modules);
  await t.action(async (ctx) => {
    const reply = createReplyBilling(ctx, customerId, { ...settings, isPaid: false });
    expect(await reply.reserve()).toBeNull();
    expect(balance.messages).toBe(0);
    await reply.release();
    await reply.release();
  });
  expect(balance.messages).toBe(1);
  expect(requests).toEqual(["/v1/check", "/v1/balances.finalize"]);
  expect(await t.run((ctx) => ctx.db.query("usageCharges").collect())).toEqual([]);
});

test("an accepted but unconfirmed reservation fails closed and releases possible funds", async () => {
  checkStatus = 202;
  const t = convexTest(schema, modules);
  await t.action(async (ctx) => {
    const reply = createReplyBilling(ctx, customerId, settings);
    expect(await reply.reserve()).toMatchObject({ status: 503 });
  });
  expect(holds.size).toBe(0);
  expect(balance.usage).toBe(1);
});

test("an uncertain confirmation retries once and records the remainder separately", async () => {
  balance.usage = 0.01;
  balance.extra_usage = 1;
  loseConfirmation = true;
  const t = convexTest(schema, modules);
  await t.action(async (ctx) => {
    const reply = createReplyBilling(ctx, customerId, settings);
    expect(await reply.reserve()).toBeNull();
    const charge = await book(reply, 0.04);
    expect(await sendCharge(ctx, charge!)).toBe(0);
    expect(await sendCharge(ctx, charge!)).toBe(0.03);
  });
  expect(balance.usage).toBe(0);
  expect(balance.extra_usage).toBeCloseTo(0.97, 9);
  expect(confirmed.size).toBe(1);
  expect(requests.filter((path) => path === "/v1/track")).toHaveLength(1);
  const ledger = await t.run((ctx) => ctx.db.query("usageCharges").collect());
  expect(ledger).toMatchObject([{ status: "settled", heldCharge: 0.01, extraPortion: 0.03 }]);
  expect(await t.query(internal.usageLedger.chargeReceipt, { chargeId: ledger[0]._id })).not.toBeNull();
});

test("own plans and own keys never reserve or debit a balance", async () => {
  const t = convexTest(schema, modules);
  await t.action(async (ctx) => {
    for (const route of [{ kind: "plan" }, { kind: "key" }, { kind: "openrouter", source: "user" }] as const) {
      const shared = usesSharedReplyBalance(route);
      expect(shared).toBe(false);
      const reply = createReplyBilling(ctx, customerId, { ...settings, shared });
      expect(await reply.reserve()).toBeNull();
      expect(await book(reply, 0.02)).toBeNull();
      await reply.release();
    }
  });
  expect(requests).toEqual([]);
});
