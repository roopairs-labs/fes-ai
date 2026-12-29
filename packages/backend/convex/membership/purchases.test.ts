/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import schema from "../schema";
import { addBillingSeat, seedBillingWorkspace } from "../../tests/fixtures/autumn";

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
  vi.stubEnv("FES_WORKSPACE_BILLING", "on");
  vi.stubEnv("SITE_URL", "https://app.example.test");
  sent = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.host !== "api.useautumn.com") throw new Error(`no answer for ${url.host}`);
    const body = request.method === "GET" ? Object.fromEntries(url.searchParams) : await request.json();
    sent.push({ path: url.pathname, body: body as Body });
    if (url.pathname === "/v1/customers") {
      return Response.json({
        id: body.id,
        email: "manager@example.test",
        stripe_id: "private",
        invoices: [{ id: "private-invoice" }],
        products: [{ id: "mini", status: "active", internal_id: "private-product" }],
        features: { usage: { balance: 5, internal_id: "private-balance" } },
      });
    }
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
    const workspaceId = await seedBillingWorkspace(ctx, BUYER.subject);
    await addBillingSeat(ctx, "member", workspaceId);
    await addBillingSeat(ctx, "admin", workspaceId, "admin");
  });
  return t;
}
type T = Awaited<ReturnType<typeof setup>>;

type Purchase = "checkout" | "attach";
const PURCHASES: readonly Purchase[] = ["checkout", "attach"];

const workspaceFor = (t: T) => t.run(async (ctx) => (await ctx.db.query("workspaces").first())!._id);
const buy = async (t: T, name: Purchase, args: { productId: string; [k: string]: unknown }, as: { subject: string } = BUYER) =>
  t.withIdentity(as).action(api.autumn[name], { expectedWorkspaceId: await workspaceFor(t), ...args });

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
  test.each(["free", "mini", "turbo", "mega"])("asks for the %s plan for the company", async (productId) => {
    const t = await setup();
    const workspaceId = await workspaceFor(t);
    await buy(t, name, { productId });
    expect(sent).toEqual([
      {
        path: `/v1/${name}`,
        body: {
          product_id: productId,
          customer_id: `workspace_${workspaceId}`,
          customer_data: { name: "Fixture company" },
          success_url: `https://app.example.test/settings/billing${productId === "free" ? "" : `?checkout=${productId}`}`,
        },
      },
    ]);
  });

  test("credits can only be bought through the dedicated hosted checkout", async () => {
    const t = await setup();
    for (const dollars of [5, 20, 500]) {
      expect(await code(buy(t, name, topUp(dollars)))).toBe("PLAN_UNAVAILABLE");
    }
    expect(sent).toEqual([]);
  });

  test("neither valid nor invalid amounts unlock a plan action for credits", async () => {
    const t = await setup();
    for (const dollars of [-5, 0, 4, 5.5, 501, NaN, Infinity]) {
      expect({ dollars, got: await code(buy(t, name, topUp(dollars))) }).toEqual({ dollars, got: "PLAN_UNAVAILABLE" });
    }
    expect(await code(buy(t, name, { productId: "extra_usage" }))).toBe("PLAN_UNAVAILABLE");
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

  test("allows admins, not members, to manage a plan", async () => {
    const t = await setup();
    expect(await code(buy(t, name, { productId: "mini" }, { subject: "member" }))).toBe("BILLING_MANAGER_REQUIRED");
    expect(sent).toEqual([]);
    expect(await code(buy(t, name, { productId: "mini" }, { subject: "admin" }))).toBe("ok");
    expect(sent[0]?.body.customer_id).toBe(`workspace_${await workspaceFor(t)}`);
  });
});

/* The three calls that come straight from the Autumn library. Who counts as
   signed in is what the rest of the app says it is (sessionState.test.ts). */
describe.each(["invite_only", "public"])("the caller Autumn hears about (%s)", (mode) => {
  const ask = async (claims: object) => {
    vi.stubEnv("FES_ACCESS_MODE", mode);
    const t = await setup();
    const workspaceId = await workspaceFor(t);
    const as = t.withIdentity({ ...BUYER, ...claims });
    await as.action(api.autumn.createCustomer, {}).catch(() => undefined);
    await as.action(api.autumn.billingPortal, { expectedWorkspaceId: workspaceId }).catch(() => undefined);
    await as.action(api.autumn.listProducts, {});
    return { workspaceId, calls: sent.map(({ path, body }) => ({ path, id: body.id ?? body.customer_id })) };
  };

  test("is the active workspace of the person signed in", async () => {
    const { workspaceId, calls } = await ask({ sts: "active" });
    expect(calls).toEqual([
      { path: "/v1/customers", id: `workspace_${workspaceId}` },
      { path: `/v1/customers/workspace_${workspaceId}/billing_portal`, id: undefined },
      { path: "/v1/products_beta", id: `workspace_${workspaceId}` },
    ]);
  });

  test.each([
    ["sts pending", { sts: "pending" }],
    ["act present", { sts: "active", act: { iss: "https://dashboard.clerk.com", sid: "sess_operator", sub: "user_operator" } }],
  ])("is nobody with %s", async (_, claims) => {
    // The price list needs no customer, so it still loads.
    expect((await ask(claims)).calls).toEqual([{ path: "/v1/products_beta", id: undefined }]);
  });
});

describe("autumn:cancel", () => {
  test("ends the workspace plan with the period already paid for", async () => {
    const t = await setup();
    const workspaceId = await workspaceFor(t);
    await t.withIdentity(BUYER).action(api.autumn.cancel, { productId: "mega", expectedWorkspaceId: workspaceId });
    expect(sent).toEqual([{ path: "/v1/cancel", body: { customer_id: `workspace_${workspaceId}`, product_id: "mega" } }]);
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

test("members get the balance, not payment or contact details or a billing portal", async () => {
  const t = await setup();
  const workspaceId = await workspaceFor(t);
  const member = t.withIdentity({ subject: "member" });
  const result = await member.action(api.autumn.createCustomer, { expectedWorkspaceId: workspaceId });
  expect(result).toEqual({
    data: { products: [{ id: "mini", status: "active" }], features: { usage: { balance: 5 } } },
    error: null,
    workspaceId,
  });
  expect(await code(member.action(api.autumn.billingPortal, { expectedWorkspaceId: workspaceId }))).toBe("BILLING_MANAGER_REQUIRED");
  expect(await code(member.action(api.autumn.cancel, { productId: "mini", expectedWorkspaceId: workspaceId }))).toBe("BILLING_MANAGER_REQUIRED");
  expect(sent).toEqual([{ path: "/v1/customers", body: { id: `workspace_${workspaceId}`, name: "Fixture company" } }]);
});
