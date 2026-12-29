/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { makeFunctionReference } from "convex/server";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import schema from "../schema";

const modules = import.meta.glob("/convex/**/*.ts");
const get = makeFunctionReference<"action">("billing/creditControls:get");
const save = makeFunctionReference<"action">("billing/creditControls:save");
const config = { enabled: true, amount: 10, trigger: 1.5, monthlyCap: 25 };

const result = {
  id: "buyer",
  currency: "usd",
  payment_method: { type: "card", private: "never return payment details" },
  subscriptions: [{ plan_id: "mini", status: "active" }],
  purchases: [{ plan_id: "extra_usage" }],
  billing_controls: { auto_topups: [] as Record<string, unknown>[] },
};
let customer: typeof result;
let requests: { path: string; body: Record<string, unknown> }[];
let acceptedUpdate: boolean;

beforeEach(() => {
  vi.stubEnv("AUTUMN_SECRET_KEY", "fixture-only");
  vi.stubEnv("FES_ACCESS_MODE", "public");
  customer = structuredClone(result);
  requests = [];
  acceptedUpdate = true;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    expect(url.origin).toBe("https://api.useautumn.com");
    expect(request.headers.get("x-api-version")).toBe("2.8.0");
    const body = await request.json();
    requests.push({ path: url.pathname, body });
    if (url.pathname === "/v1/customers.update" && acceptedUpdate) {
      customer.billing_controls = body.billing_controls;
    }
    return Response.json(customer);
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const buyer = () => convexTest(schema, modules).withIdentity({ subject: "buyer" });

test("automatic top-ups are off until the buyer elects to use them", async () => {
  const settings = await buyer().action(get, {});
  expect(settings).toMatchObject({ enabled: false, canEnable: true, monthlyCap: null });
  expect(settings).not.toHaveProperty("payment_method");
});

test("only the signed-in buyer can manage their capped USD top-up setting", async () => {
  await expect(convexTest(schema, modules).action(get, {})).rejects.toThrow();
  expect(requests).toHaveLength(0);
  const settings = await buyer().action(save, config);
  expect(requests.filter(({ path }) => path.endsWith(".update"))).toEqual([{
    path: "/v1/customers.update",
    body: {
      customer_id: "buyer",
      billing_controls: { auto_topups: [{
        feature_id: "extra_usage",
        enabled: true,
        threshold: 1.5,
        quantity: 10,
        purchase_limit: { limit_type: "amount", limit: 25, interval: "month", interval_count: 1 },
      }] },
    },
  }]);
  expect(settings).toMatchObject({ enabled: true, amount: 10, trigger: 1.5, monthlyCap: 25 });
});

test("refuses caps that would not cover one top-up and never writes an uncapped setting", async () => {
  await expect(buyer().action(save, { ...config, monthlyCap: 9 })).rejects.toThrow("covers at least one top-up");
  expect(requests).toHaveLength(0);
});

test("refuses to enable automatic top-ups without existing prepaid credits and a card", async () => {
  customer.purchases = [];
  await expect(buyer().action(save, config)).rejects.toThrow("Buy credits with a saved card");
  expect(requests.map(({ path }) => path)).toEqual(["/v1/customers.get"]);
});

test("reads a paused setting after declines without trying the card again", async () => {
  customer.billing_controls.auto_topups = [{
    feature_id: "extra_usage",
    enabled: true,
    threshold: 1.5,
    quantity: 10,
    purchase_limit: { limit_type: "amount", limit: 25, interval: "month", interval_count: 1, amount: 20, next_reset_at: 99 },
    suspension: { reason: "consecutive_failures" },
  }];
  expect(await buyer().action(get, {})).toMatchObject({
    enabled: true, paused: "payment_failed", spent: 20, monthlyCap: 25, resetsAt: 99,
  });
  expect(requests.map(({ path }) => path)).toEqual(["/v1/customers.get"]);
});

test("does not report success when the cap has not been confirmed by billing", async () => {
  acceptedUpdate = false;
  await expect(buyer().action(save, config)).rejects.toThrow("haven’t appeared yet");
});
