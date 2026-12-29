/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { internal } from "../_generated/api";
import schema from "../schema";
import { chargeUsage } from "../usageLedger";
import { holdReplyBalance, releaseUnusedReplyHold } from "./replyHolds";

const modules = import.meta.glob("/convex/**/*.ts");
const customerId = "fixture-customer";
const shared = { customerId, source: "shared", pool: "included" } as const;

let included: number;
let outage: number;
let loseHoldResponse: boolean;
let locks: Map<string, { amount: number; expiresAt: number }>;
let requests: string[];

beforeEach(() => {
  vi.stubEnv("AUTUMN_SECRET_KEY", "fixture-only");
  vi.useFakeTimers({ toFake: ["Date"] });
  included = 0.01;
  outage = 0;
  loseHoldResponse = false;
  locks = new Map();
  requests = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const path = new URL(request.url).pathname;
    requests.push(path);
    for (const [id, hold] of locks) {
      if (hold.expiresAt <= Date.now()) {
        locks.delete(id);
        included += hold.amount;
      }
    }
    if (path === "/v1/check") {
      if (outage) return Response.json({ allowed: true }, { status: outage });
      const body = await request.json();
      expect(request.headers.get("x-api-version")).toBe("2.8.0");
      expect(request.headers.get("Idempotency-Key")).toBe(body.lock.lock_id);
      expect(body.send_event).toBe(true);
      expect(body.lock.overage_behavior).toBe("reject");
      expect(body.lock.expires_at).toBeGreaterThan(Date.now());
      if (body.feature_id !== "ai_cost" || included < body.required_balance) {
        return Response.json({ allowed: false });
      }
      included -= body.required_balance;
      locks.set(body.lock.lock_id, { amount: body.required_balance, expiresAt: body.lock.expires_at });
      if (loseHoldResponse) throw new Error("The hold response was lost.");
      return Response.json({ allowed: true });
    }
    if (path === "/v1/balances.finalize") {
      const body = await request.json();
      const hold = locks.get(body.lock_id);
      expect(body).toMatchObject({ customer_id: customerId, action: "release" });
      if (!hold) return Response.json({
        code: "invalid_request", message: `Lock not found for ID: ${body.lock_id}`,
      }, { status: 400 });
      locks.delete(body.lock_id);
      included += hold.amount;
      return Response.json({ success: true });
    }
    if (path === "/v1/track") {
      const body = await request.json();
      expect(body.feature_id).toBe("ai_cost");
      included -= body.value;
      return Response.json({ code: "event_received" });
    }
    return Response.json({ id: customerId, features: { usage: { balance: included } } });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

test("two replies cannot both reserve the last cent; Stop charges only the measured cost", async () => {
  const t = convexTest(schema, modules);
  const results = await Promise.all([
    t.action((ctx) => holdReplyBalance(ctx, shared)),
    t.action((ctx) => holdReplyBalance(ctx, shared)),
  ]);
  expect(results.map((result) => result.kind).sort()).toEqual(["busy", "held"]);
  const held = results.find((result) => result.kind === "held")!;
  expect(included).toBeLessThan(0.01);
  await t.action((ctx) => chargeUsage(ctx, {
    customerId,
    idempotencyKey: "partial-reply",
    source: "assistant_turn",
    feature: "ai_cost",
    amount: 0.007,
    balanceHold: held.hold,
  }));
  expect(locks.size).toBe(0);
  expect(included).toBeCloseTo(0.003, 9);
  expect(await t.run((ctx) => ctx.db.query("usageCharges").unique())).toMatchObject({
    amount: 0.007, status: "settled", holdReleased: true,
  });
});

test("a dropped reply can release a known hold, and an abandoned hold expires", async () => {
  const t = convexTest(schema, modules);
  const started = await t.action((ctx) => holdReplyBalance(ctx, shared));
  if (started.kind !== "held") throw new Error("The fixture should hold.");
  await t.action((ctx) => releaseUnusedReplyHold(ctx, customerId, started.hold));
  expect(included).toBeCloseTo(0.01, 9);
  expect(requests).not.toContain("/v1/track");
  const abandoned = await t.action((ctx) => holdReplyBalance(ctx, shared));
  if (abandoned.kind !== "held") throw new Error("The fixture should hold.");
  vi.setSystemTime(abandoned.hold.expiresAt + 1);
  await t.mutation(internal.billing.leases.prune, { now: Date.now(), limit: 10 });
  const resumed = await t.action((ctx) => holdReplyBalance(ctx, shared));
  if (resumed.kind !== "held") throw new Error("An expired hold should not block a new reply.");
  await t.action((ctx) => releaseUnusedReplyHold(ctx, customerId, resumed.hold));
  expect(included).toBeCloseTo(0.01, 9);
});

test.each([202, 503])("a balance check returning HTTP %i does not admit a reply", async (status) => {
  outage = status;
  const t = convexTest(schema, modules);
  expect(await t.action((ctx) => holdReplyBalance(ctx, shared))).toEqual({ kind: "unavailable" });
  expect(await t.run((ctx) => ctx.db.query("billingLeases").first())).toBeNull();
});

test("releases a hold when Autumn created it but the answer was lost", async () => {
  const t = convexTest(schema, modules);
  loseHoldResponse = true;
  expect(await t.action((ctx) => holdReplyBalance(ctx, shared))).toEqual({ kind: "unavailable" });
  expect(locks.size).toBe(0);
  expect(included).toBeCloseTo(0.01, 9);
});

test.each(["own_key", "own_plan"] as const)("%s never contacts billing", async (source) => {
  const t = convexTest(schema, modules);
  expect(await t.action((ctx) => holdReplyBalance(ctx, { ...shared, source }))).toEqual({ kind: "bypassed" });
  expect(requests).toEqual([]);
  expect(await t.run((ctx) => ctx.db.query("billingLeases").first())).toBeNull();
});
