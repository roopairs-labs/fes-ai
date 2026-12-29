/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { addBillingSeat, seedBillingWorkspace } from "../../tests/fixtures/autumn";
import { api } from "../_generated/api";
import schema from "../schema";

const files = import.meta.glob("/convex/**/*.ts");
const start = api.billing.creditsCheckout.start;
const fixtureUrl = "https://checkout.stripe.com/c/pay/disposable-session";

let plan: string;
let unlimited: boolean;
let status: number;
let checkoutUrl: string | null;
let payloads: unknown[];
let lookedUp: string[];
let onLookup: () => Promise<void>;
let onCheckout: () => Promise<void>;

beforeEach(() => {
  vi.stubEnv("AUTUMN_SECRET_KEY", "fixture-only");
  vi.stubEnv("FES_WORKSPACE_BILLING", "on");
  vi.stubEnv("FES_ACCESS_MODE", "public");
  vi.stubEnv("SITE_URL", "https://app.example.test");
  plan = "mini";
  unlimited = false;
  status = 200;
  checkoutUrl = fixtureUrl;
  payloads = [];
  lookedUp = [];
  onLookup = async () => {};
  onCheckout = async () => {};
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const { origin, pathname } = new URL(request.url);
    expect(origin).toBe("https://api.useautumn.com");
    if (pathname.startsWith("/v1/customers/workspace_")) {
      const id = pathname.split("/").at(-1)!;
      lookedUp.push(id);
      await onLookup();
      return Response.json({
        id, products: [{ id: plan, status: "active" }], features: { usage: { unlimited } },
      });
    }
    expect(pathname).toBe("/v1/checkout");
    expect(request.headers.get("x-api-version")).toBe("1.2");
    payloads.push(await request.json());
    await onCheckout();
    return Response.json({ url: checkoutUrl }, { status });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function buyer() {
  const t = convexTest(schema, files);
  const workspaceId = await t.run((ctx) => seedBillingWorkspace(ctx, "buyer"));
  return { t, workspaceId, buy: (amount: number) =>
    t.withIdentity({ subject: "buyer" }).action(start, { amount, expectedWorkspaceId: workspaceId })
  };
}

test("opens hosted checkout for the buyer and never charges a saved card directly", async () => {
  const { buy, workspaceId } = await buyer();
  expect(await buy(5)).toEqual({ url: fixtureUrl });
  expect(lookedUp).toEqual([`workspace_${workspaceId}`]);
  expect(payloads).toEqual([{
    customer_id: `workspace_${workspaceId}`,
    product_id: "extra_usage",
    options: [{ feature_id: "extra_usage", quantity: 5 }],
    success_url: "https://app.example.test/settings/extra-usage?checkout=credits",
    force_checkout: true,
  }]);
});

test.each([4, 500.01, 501, 25.5])("rejects %s before checkout", async (amount) => {
  await expect((await buyer()).buy(amount)).rejects.toThrow("whole dollars");
  expect(payloads).toHaveLength(0);
});

test("free, unlimited, and signed-out customers cannot open checkout", async () => {
  plan = "free";
  const { buy } = await buyer();
  await expect(buy(5)).rejects.toThrow("Only paid plans with a usage limit");
  plan = "mini";
  unlimited = true;
  await expect(buy(5)).rejects.toThrow("Only paid plans with a usage limit");
  await expect(convexTest(schema, files).action(start, { amount: 5 })).rejects.toThrow();
  expect(payloads).toHaveLength(0);
});

test("only an active seat reaches checkout in an invite-only deployment", async () => {
  vi.stubEnv("FES_ACCESS_MODE", "invite_only");
  const t = convexTest(schema, files);
  const session = t.withIdentity({ subject: "buyer" });
  await expect(session.action(start, { amount: 5 })).rejects.toThrow();
  expect(payloads).toHaveLength(0);

  const workspaceId = await t.run((ctx) => seedBillingWorkspace(ctx, "buyer"));
  await expect(session.action(start, { amount: 5, expectedWorkspaceId: workspaceId })).resolves.toEqual({ url: fixtureUrl });
  expect(payloads).toHaveLength(1);
});

test("a member or an outdated workspace cannot reach the billing provider", async () => {
  const { t, workspaceId } = await buyer();
  const otherWorkspace = await t.run(async (ctx) => {
    await addBillingSeat(ctx, "reader", workspaceId);
    return await seedBillingWorkspace(ctx, "other-owner");
  });
  await expect(t.withIdentity({ subject: "reader" }).action(start, {
    amount: 5, expectedWorkspaceId: workspaceId,
  })).rejects.toThrow("Only workspace owners and admins");
  await expect(t.withIdentity({ subject: "buyer" }).action(start, {
    amount: 5, expectedWorkspaceId: otherWorkspace,
  })).rejects.toThrow("Your workspace changed");
  expect(lookedUp).toEqual([]);
  expect(payloads).toEqual([]);
});

test("a move during the balance lookup cannot start checkout for either workspace", async () => {
  const { t, workspaceId, buy } = await buyer();
  onLookup = async () => {
    await t.run(async (ctx) => {
      const seat = await ctx.db.query("memberships").withIndex("by_user_status", (q) =>
        q.eq("userId", "buyer").eq("status", "active"),
      ).unique();
      await ctx.db.patch(seat!._id, { status: "removed" });
      await seedBillingWorkspace(ctx, "buyer");
    });
  };
  await expect(buy(5)).rejects.toThrow("Your workspace changed");
  expect(lookedUp).toEqual([`workspace_${workspaceId}`]);
  expect(payloads).toEqual([]);
});

test("a demotion while checkout is being created does not expose the payment URL", async () => {
  const { t, buy, workspaceId } = await buyer();
  onCheckout = async () => {
    await t.run(async (ctx) => {
      const seat = await ctx.db.query("memberships").withIndex("by_user_status", (q) =>
        q.eq("userId", "buyer").eq("status", "active"),
      ).unique();
      await ctx.db.patch(seat!._id, { role: "member" });
    });
  };
  await expect(buy(5)).rejects.toThrow("Only workspace owners and admins");
  expect(payloads).toMatchObject([{ customer_id: `workspace_${workspaceId}`, force_checkout: true }]);
});

test.each([
  [202, fixtureUrl],
  [200, null],
  [200, "https://checkout.stripe.com.example.test/like-stripe"],
])("does not redirect on an unconfirmed or unexpected checkout (%s, %s)", async (code, url) => {
  status = code;
  checkoutUrl = url;
  await expect((await buyer()).buy(5)).rejects.toThrow("couldn’t open secure checkout");
});
