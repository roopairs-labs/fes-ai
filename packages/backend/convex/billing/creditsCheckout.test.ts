/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { makeFunctionReference } from "convex/server";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import schema from "../schema";

const files = import.meta.glob("/convex/**/*.ts");
const start = makeFunctionReference<"action", { amount: number }, { url: string }>("billing/creditsCheckout:start");
const fixtureUrl = "https://checkout.stripe.com/c/pay/disposable-session";

let plan: string;
let unlimited: boolean;
let status: number;
let checkoutUrl: string | null;
let payloads: unknown[];

beforeEach(() => {
  vi.stubEnv("AUTUMN_SECRET_KEY", "fixture-only");
  vi.stubEnv("FES_ACCESS_MODE", "public");
  vi.stubEnv("SITE_URL", "https://app.example.test");
  plan = "mini";
  unlimited = false;
  status = 200;
  checkoutUrl = fixtureUrl;
  payloads = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const { origin, pathname } = new URL(request.url);
    expect(origin).toBe("https://api.useautumn.com");
    if (pathname === "/v1/customers/buyer") {
      return Response.json({
        id: "buyer", products: [{ id: plan, status: "active" }], features: { usage: { unlimited } },
      });
    }
    expect(pathname).toBe("/v1/checkout");
    expect(request.headers.get("x-api-version")).toBe("1.2");
    payloads.push(await request.json());
    return Response.json({ url: checkoutUrl }, { status });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const buyer = () => convexTest(schema, files).withIdentity({ subject: "buyer" });

test("opens hosted checkout for the buyer and never charges a saved card directly", async () => {
  expect(await buyer().action(start, { amount: 5 })).toEqual({ url: fixtureUrl });
  expect(payloads).toEqual([{
    customer_id: "buyer",
    product_id: "extra_usage",
    options: [{ feature_id: "extra_usage", quantity: 5 }],
    success_url: "https://app.example.test/settings/extra-usage?checkout=credits",
    force_checkout: true,
  }]);
});

test.each([4, 500.01, 501, 25.5])("rejects %s before checkout", async (amount) => {
  await expect(buyer().action(start, { amount })).rejects.toThrow("whole dollars");
  expect(payloads).toHaveLength(0);
});

test("free, unlimited, and signed-out customers cannot open checkout", async () => {
  plan = "free";
  await expect(buyer().action(start, { amount: 5 })).rejects.toThrow();
  plan = "mini";
  unlimited = true;
  await expect(buyer().action(start, { amount: 5 })).rejects.toThrow();
  await expect(convexTest(schema, files).action(start, { amount: 5 })).rejects.toThrow();
  expect(payloads).toHaveLength(0);
});

test("only an active seat reaches checkout in an invite-only deployment", async () => {
  vi.stubEnv("FES_ACCESS_MODE", "invite_only");
  const t = convexTest(schema, files);
  const session = t.withIdentity({ subject: "buyer" });
  await expect(session.action(start, { amount: 5 })).rejects.toThrow();
  expect(payloads).toHaveLength(0);

  await t.run(async (ctx) => {
    const workspaceId = await ctx.db.insert("workspaces", {
      name: "Test workspace", ownerUserId: "buyer", kind: "company", createdAt: 1,
    });
    await ctx.db.insert("memberships", {
      workspaceId, userId: "buyer", email: "buyer@example.test", role: "owner",
      status: "active", createdAt: 1, updatedAt: 1,
    });
  });
  await expect(session.action(start, { amount: 5 })).resolves.toEqual({ url: fixtureUrl });
  expect(payloads).toHaveLength(1);
});

test.each([
  [202, fixtureUrl],
  [200, null],
  [200, "https://checkout.stripe.com.example.test/like-stripe"],
])("does not redirect on an unconfirmed or unexpected checkout (%s, %s)", async (code, url) => {
  status = code;
  checkoutUrl = url;
  await expect(buyer().action(start, { amount: 5 })).rejects.toThrow("couldn’t open secure checkout");
});
