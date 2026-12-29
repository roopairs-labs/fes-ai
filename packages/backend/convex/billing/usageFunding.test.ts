/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import schema from "../schema";

const modules = import.meta.glob("/convex/**/*.ts");

beforeEach(() => vi.stubEnv("FES_ACCESS_MODE", "public"));
afterEach(() => vi.unstubAllEnvs());

test("zero-dollar funded replies and confirmed split costs appear only for their owner", async () => {
  const t = convexTest(schema, modules);
  const ids = await t.run(async (ctx) => {
    const threadId = await ctx.db.insert("threads", { userId: "buyer", title: "Usage", createdAt: 1, updatedAt: 1 });
    const add = (createdAt: number, fields: { personalUsageSource?: "plan" | "key"; usageCost?: number }) =>
      ctx.db.insert("messages", { threadId, userId: "buyer", role: "assistant", status: "complete", content: "", createdAt, updatedAt: createdAt, ...fields });
    return {
      old: await add(1, { usageCost: 0.16 }),
      plan: await add(2, { personalUsageSource: "plan" }),
      key: await add(3, { personalUsageSource: "key", usageCost: 0 }),
      split: await add(4, { usageCost: 0.4 }),
      free: await add(5, { usageCost: 0 }),
      blank: await add(6, {}),
    };
  });
  async function settle(
    assistantId: typeof ids.free,
    feature: "messages" | "ai_cost",
    portions: { includedPortion?: number; extraPortion?: number; freeUnits?: number },
  ) {
    const chargeId = await t.mutation(internal.usageLedger.openCharge, {
      customerId: "buyer", idempotencyKey: `charge-${feature}`, feature,
      amount: feature === "messages" ? 1 : 0.2, source: "test", assistantId,
    });
    const token = `token-${feature}`;
    await t.mutation(internal.usageLedger.claimCharge, { chargeId: chargeId!, token, expiresAt: Date.now() + 60_000 });
    await t.mutation(internal.usageLedger.markChargeSettled, { chargeId: chargeId!, token, ...portions });
    await t.mutation(internal.usageLedger.markChargeSettled, { chargeId: chargeId!, token, ...portions });
  }
  await settle(ids.split, "ai_cost", { includedPortion: 0.15, extraPortion: 0.05 });
  await settle(ids.free, "messages", { freeUnits: 1 });

  const usage = await t.withIdentity({ subject: "buyer" }).query(api.messages.recentUsage, { limit: 5 });
  expect(usage).toMatchObject([
    { id: ids.free, freeUsageUnits: 1 },
    { id: ids.split, usageCost: 0.4, includedUsageCost: 0.15, extraUsageCost: 0.05 },
    { id: ids.key, personalUsageSource: "key", usageCost: 0 },
    { id: ids.plan, personalUsageSource: "plan", usageCost: 0 },
    { id: ids.old, personalUsageSource: null, includedUsageCost: null, freeUsageUnits: null },
  ]);
  expect(await t.withIdentity({ subject: "another-person" }).query(api.messages.recentUsage, {})).toEqual([]);
});

test.each(["standard", "locked"] as const)("a late %s receipt settles the ledger without changing a newer attempt", async (kind) => {
  const t = convexTest(schema, modules);
  const assistantId = await t.run(async (ctx) => {
    const threadId = await ctx.db.insert("threads", { userId: "buyer", title: "Usage", createdAt: 1, updatedAt: 1 });
    return ctx.db.insert("messages", {
      threadId, userId: "buyer", role: "assistant", content: "", createdAt: 1, updatedAt: 1,
      status: "streaming", ...(kind === "locked" ? { lockedAttemptId: "next" } : { streamId: "next" }),
    });
  });
  const chargeId = await t.mutation(internal.usageLedger.openCharge, {
    customerId: "buyer", idempotencyKey: "old-charge", feature: "ai_cost", amount: 0.05,
    source: "test", assistantId, assistantAttempt: { kind, id: "previous" }, messageCost: 0.1,
  });
  const token = "claim";
  await t.mutation(internal.usageLedger.claimCharge, { chargeId: chargeId!, token, expiresAt: Date.now() + 60_000 });
  await t.mutation(internal.usageLedger.markChargeSettled, { chargeId: chargeId!, token, includedPortion: 0.02, extraPortion: 0.03 });
  await t.run(async (ctx) => {
    expect(await ctx.db.get(chargeId!)).toMatchObject({ status: "settled" });
    const message = await ctx.db.get(assistantId);
    expect(message).not.toHaveProperty("usageCost");
    expect(message).not.toHaveProperty("includedUsageCost");
    expect(message).not.toHaveProperty("extraUsageCost");
  });
});
