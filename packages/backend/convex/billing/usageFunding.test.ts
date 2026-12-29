/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import schema from "../schema";
import { autumnFixture, seedBillingWorkspace } from "../../tests/fixtures/autumn";

const modules = import.meta.glob("/convex/**/*.ts");

beforeEach(() => vi.stubEnv("FES_ACCESS_MODE", "public"));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

test("zero-dollar funded replies and confirmed split costs appear only for their owner", async () => {
  const t = convexTest(schema, modules);
  const ids = await t.run(async (ctx) => {
    const threadId = await ctx.db.insert("threads", { userId: "buyer", title: "Usage", createdAt: 1, updatedAt: 1 });
    const add = (createdAt: number, fields: { personalUsageSource?: "plan" | "key"; usageCost?: number }) =>
      ctx.db.insert("messages", { threadId, userId: "buyer", role: "assistant", status: "complete", content: "", streamId: `stream-${createdAt}`, createdAt, updatedAt: createdAt, ...fields });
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
      assistantAttempt: { kind: "standard", id: feature === "messages" ? "stream-5" : "stream-4" },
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

test.each(["standard", "locked", "unlinked", "legacy-locked"] as const)("a late %s receipt settles the ledger without changing a newer attempt", async (kind) => {
  const t = convexTest(schema, modules);
  const assistantId = await t.run(async (ctx) => {
    const threadId = await ctx.db.insert("threads", { userId: "buyer", title: "Usage", createdAt: 1, updatedAt: 1 });
    return ctx.db.insert("messages", {
      threadId, userId: "buyer", role: "assistant", content: "", createdAt: 1, updatedAt: 1,
      status: "streaming",
      ...(kind === "locked" ? { lockedAttemptId: "next" } : kind === "legacy-locked" ? {} : { streamId: "next" }),
    });
  });
  const chargeId = await t.mutation(internal.usageLedger.openCharge, {
    customerId: "buyer", idempotencyKey: "old-charge", feature: "ai_cost", amount: 0.05,
    source: "test", assistantId, messageCost: 0.1,
    ...(kind !== "unlinked" && {
      assistantAttempt: kind === "legacy-locked" ? { kind: "locked", id: null } : { kind, id: "previous" },
    }),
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

test.each([false, true])("a background paint bills the attempt that started it (retried: %s)", async (retried) => {
  vi.stubEnv("AUTUMN_SECRET_KEY", "fixture-only");
  vi.stubEnv("FES_WORKSPACE_BILLING", "on");
  vi.stubEnv("OPENROUTER_API_KEY", "fixture-deployment-key");
  const t = convexTest(schema, modules);
  const { threadId, assistantId } = await t.run(async (ctx) => {
    const billingWorkspaceId = await seedBillingWorkspace(ctx, "buyer");
    const threadId = await ctx.db.insert("threads", { userId: "buyer", title: "Usage", createdAt: 1, updatedAt: 1 });
    const assistantId = await ctx.db.insert("messages", {
      threadId, userId: "buyer", role: "assistant", content: "", createdAt: 1, updatedAt: 1,
      status: "streaming", streamId: "previous",
      billingWorkspaceId,
      phases: [{ kind: "image", prompt: "Cooler", callIdx: 0, contentOffset: 0, pending: true }],
    });
    return { threadId, assistantId };
  });
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const { hostname, pathname } = new URL(request.url);
    if (hostname === "api.useautumn.com") {
      return autumnFixture(request, { features: { usage: { balance: 0.01 }, extra_usage: { balance: 5 } } });
    }
    if (hostname === "openrouter.ai" && pathname === "/api/v1/images") {
      if (retried) {
        await t.run((ctx) => ctx.db.patch(assistantId, { streamId: "next", phases: [], usageCost: 0 }));
      }
      return Response.json({ data: [{ b64_json: btoa("fixture image") }], usage: { cost: 0.02 } });
    }
    throw new Error(`Unexpected request to ${hostname}${pathname}`);
  });
  await t.action(internal.imageWorker.paintImage, {
    threadId, assistantId, userId: "buyer", callIdx: 0, streamId: "previous", billingKey: "paint-0",
  });
  await t.run(async (ctx) => {
    expect(await ctx.db.query("usageCharges").collect()).toMatchObject([{
      status: "settled", includedPortion: 0.01, extraPortion: 0.03,
    }]);
    const message = await ctx.db.get(assistantId);
    if (retried) {
      expect(message).toMatchObject({ streamId: "next", usageCost: 0 });
      expect(message).not.toHaveProperty("includedUsageCost");
      expect(message).not.toHaveProperty("extraUsageCost");
    } else {
      expect(message).toMatchObject({ usageCost: 0.04, includedUsageCost: 0.01, extraUsageCost: 0.03 });
    }
  });
});
