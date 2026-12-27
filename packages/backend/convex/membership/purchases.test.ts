/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import schema from "../schema";

/* What a browser may ask for when someone buys, changes or cancels a plan:
   the product and, for extra usage, the amount. Autumn is the only outside
   call, answered here from memory, so each test reads the request that left. */

const modules = import.meta.glob("/convex/**/*.ts");
const BUYER = { subject: "bob" };

type Body = Record<string, unknown>;
let sent: { path: string; body: Body }[] = [];

beforeEach(() => {
  vi.stubEnv("FES_ACCESS_MODE", "invite_only");
  vi.stubEnv("AUTUMN_SECRET_KEY", "test-placeholder");
  sent = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.host !== "api.useautumn.com") throw new Error(`no answer for ${url.host}`);
    sent.push({ path: url.pathname, body: (await request.json()) as Body });
    return Response.json({ url: "https://pay.test/session" });
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function setup() {
  const t = convexTest(schema, modules);
  await t.run(async (ctx) => {
    const now = Date.now();
    const workspaceId = await ctx.db.insert("workspaces", {
      name: "Acme HVAC",
      ownerUserId: "bob",
      createdAt: now,
      kind: "company",
    });
    await ctx.db.insert("memberships", {
      workspaceId,
      userId: "bob",
      email: "bob@acme.test",
      role: "member",
      status: "active",
      createdAt: now,
      updatedAt: now,
    });
  });
  return t;
}
type T = Awaited<ReturnType<typeof setup>>;

type Purchase = "checkout" | "attach";
const PURCHASES: readonly Purchase[] = ["checkout", "attach"];

const buy = (t: T, name: Purchase, args: object, as: { subject: string } = BUYER) =>
  t.withIdentity(as).action(api.autumn[name], args as { productId: string });

const topUp = (quantity: number) => ({
  productId: "extra_usage",
  options: [{ featureId: "extra_usage", quantity }],
});

async function code(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    return (error as { data?: { code?: string } }).data?.code ?? "UNCODED";
  }
  return "ok";
}

describe.each(PURCHASES)("autumn:%s", (name) => {
  test.each(["free", "mini", "turbo", "mega"])("asks for the %s plan for the caller", async (productId) => {
    const t = await setup();
    await buy(t, name, { productId });
    expect(sent).toEqual([
      {
        path: `/v1/${name}`,
        body: { product_id: productId, customer_id: "bob", customer_data: {} },
      },
    ]);
  });

  test("passes on the amount of a top-up", async () => {
    const t = await setup();
    for (const dollars of [5, 20, 500]) await buy(t, name, topUp(dollars));
    expect(sent.map(({ body }) => body.options)).toEqual(
      [5, 20, 500].map((quantity) => [{ feature_id: "extra_usage", quantity }]),
    );
  });

  test("takes whole dollar top-ups from $5 to $500", async () => {
    const t = await setup();
    for (const dollars of [-5, 0, 4, 5.5, 501, NaN, Infinity]) {
      expect({ dollars, got: await code(buy(t, name, topUp(dollars))) }).toEqual({ dollars, got: "TOPUP_AMOUNT" });
    }
    expect(await code(buy(t, name, { productId: "extra_usage" }))).toBe("TOPUP_AMOUNT");
    expect(sent).toEqual([]);
  });

  test("takes only plans the app sells, each without an amount", async () => {
    const t = await setup();
    expect(await code(buy(t, name, { productId: "legacy" }))).toBe("PLAN_UNAVAILABLE");
    expect(await code(buy(t, name, { ...topUp(20), productId: "mega" }))).toBe("PLAN_UNAVAILABLE");
    expect(sent).toEqual([]);
  });

  test.each([
    ["checkoutSessionParams", { locale: "en" }],
    ["customerData", { email: "bob@acme.test" }],
    ["entityData", {}],
    ["entityId", "site-1"],
    ["forceCheckout", true],
    ["freeTrial", true],
    ["invoice", true],
    ["metadata", {}],
    ["productIds", ["mini"]],
    ["reward", "code"],
    ["successUrl", "https://app.test"],
  ])("takes no %s from the browser", async (field, value) => {
    const t = await setup();
    await expect(buy(t, name, { productId: "mini", [field]: value })).rejects.toThrow(/unexpected field|extra field/i);
    expect(sent).toEqual([]);
  });

  test("sells Platinum only while it is open", async () => {
    const t = await setup();
    for (const productId of ["platinum", "platinum_max"]) {
      expect(await code(buy(t, name, { productId }))).toBe("PLATINUM_CLOSED");
    }
    expect(sent).toEqual([]);
    await t.run(async (ctx) => {
      await ctx.db.insert("platinumConfig", { open: true, updatedAt: Date.now() });
    });
    await buy(t, name, { productId: "platinum" });
    expect(sent.map(({ body }) => body.product_id)).toEqual(["platinum"]);
  });

  test("needs a seat", async () => {
    const t = await setup();
    expect(await code(buy(t, name, { productId: "mini" }, { subject: "stranger" }))).toBe("NOT_A_MEMBER");
    expect(sent).toEqual([]);
  });
});

describe("autumn:cancel", () => {
  test("ends the caller's plan with the period already paid for", async () => {
    const t = await setup();
    await t.withIdentity(BUYER).action(api.autumn.cancel, { productId: "mega" });
    expect(sent).toEqual([{ path: "/v1/cancel", body: { customer_id: "bob", product_id: "mega" } }]);
  });

  test("takes only the plan", async () => {
    const t = await setup();
    const args = { productId: "mega", cancelImmediately: true };
    await expect(t.withIdentity(BUYER).action(api.autumn.cancel, args)).rejects.toThrow(/unexpected field|extra field/i);
    expect(sent).toEqual([]);
  });

  test("needs a seat", async () => {
    const t = await setup();
    const call = t.withIdentity({ subject: "stranger" }).action(api.autumn.cancel, { productId: "mega" });
    expect(await code(call)).toBe("NOT_A_MEMBER");
    expect(sent).toEqual([]);
  });
});
