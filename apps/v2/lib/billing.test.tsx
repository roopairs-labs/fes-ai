// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { act } from "react";
import { getFunctionName } from "convex/server";

import { mountInTest } from "@/components/team/mount-in-test";

/* Runs for real, with only Convex and Clerk stood in for. What matters is when
   Autumn is asked, whose answer is shown, and that no purchase can throw or
   pass for something it isn't. */

/** Screens that open closer together than this share one answer. */
const SHARED_FOR_MS = 2_100;

type Asked = { name: string; args: unknown; by: string | null; answer: (value: unknown) => Promise<void>; lose: () => Promise<void> };

let active = false;
let billing: "on" | "off" | "unknown";
let auth: { isLoading: boolean; isAuthenticated: boolean };
let person: string | null;
let workspace: { workspaceId: string; name: string; canManage: boolean } | null;
let asked: Asked[] = [];

const convexClient = {
  action: (ref: unknown, args: unknown) =>
    new Promise((resolve, reject) =>
      asked.push({
        name: getFunctionName(ref as never).replace("autumn:", ""),
        args,
        by: person,
        answer: (value) => act(async () => resolve(value)),
        lose: () => act(async () => reject(new Error("Connection lost while action was in flight"))),
      }),
    ),
};
const convex = { ...(await import("convex/react")) };
mock.module("convex/react", () => ({
  ...convex,
  useConvex: () => (active ? convexClient : convex.useConvex()),
  useConvexAuth: () => (active ? auth : convex.useConvexAuth()),
  useQuery: (request: unknown, args: unknown) =>
    active ? (args === "skip" ? undefined : workspace) : convex.useQuery(request as never, args as never),
  useQueries: (requests: unknown) =>
    active ? (billing === "unknown" ? {} : { features: { billing: billing === "on" } }) : convex.useQueries(requests as never),
}));
const clerk = { ...(await import("@clerk/nextjs")) };
mock.module("@clerk/nextjs", () => ({
  ...clerk,
  useUser: () => (active ? { user: person ? { id: person } : null } : clerk.useUser()),
}));

/* A fresh copy: another test file may be standing in for this module. */
const billingModule: string = "./billing?for-real";
const { useCustomer, usePricingTable } = (await import(billingModule)) as typeof import("./billing");

const shown = {} as { mine: ReturnType<typeof useCustomer>; plans: ReturnType<typeof usePricingTable> };
function Screen() {
  Object.assign(shown, { mine: useCustomer(), plans: usePricingTable() });
  return null;
}
function AccountMenu() {
  useCustomer();
  return null;
}
const app = (menuOpen = true) => (
  <>
    <Screen />
    {menuOpen && <AccountMenu />}
  </>
);
const signedOut = () => {
  person = null;
  auth = { isLoading: false, isAuthenticated: false };
};
/** Each test has people of its own: what is saved outlives a test. */
const signedIn = (id: string) => {
  person = id;
  workspace = { workspaceId: `workspace-for-${id}`, name: "Test workspace", canManage: true };
  auth = { isLoading: false, isAuthenticated: true };
};
const names = () => asked.map(({ name }) => name).sort();
const take = (name: string) => asked.splice(asked.findIndex((call) => call.name === name), 1)[0]!;
const on = (plan: string) => ({ data: { id: "c", products: [{ id: plan, status: "active" }], features: {} }, error: null });
const sold = (plan: string) => ({ data: { list: [{ id: plan, scenario: "active" }] }, error: null });

let page: Awaited<ReturnType<typeof mountInTest>>;
beforeEach(() => {
  active = true;
  billing = "on";
  asked = [];
});
afterEach(() => page.unmount());
afterAll(() => {
  active = false;
});

describe("when Autumn is asked", () => {
  test("once, and only when Convex knows who it is", async () => {
    billing = "unknown";
    person = "early";
    auth = { isLoading: true, isAuthenticated: false };
    page = await mountInTest(app());
    billing = "on";
    await page.render(app());
    expect(asked).toEqual([]);
    expect(shown.mine).toMatchObject({ customer: null, isLoading: true, error: null });

    signedIn("early");
    await page.render(app());
    await page.render(app());
    expect(names()).toEqual(["createCustomer", "listProducts"]);
    await take("createCustomer").answer(on("mini"));
    expect(shown.mine).toMatchObject({ customer: { products: [{ id: "mini" }] }, isLoading: false, error: null });
  });

  test("again when a screen that shows it opens later", async () => {
    signedIn("later");
    page = await mountInTest(app(false));
    for (const call of asked.splice(0)) await call.answer(call.name === "listProducts" ? sold("mini") : on("mini"));

    await act(() => new Promise((done) => setTimeout(done, SHARED_FOR_MS)));
    expect(asked).toEqual([]);
    await page.render(app(true));
    expect(names()).toEqual(["createCustomer"]);
    expect(shown.mine).toMatchObject({ customer: { products: [{ id: "mini" }] }, isLoading: false });
  });

  test("never with billing off or nobody signed in, and it says why", async () => {
    billing = "off";
    signedIn("nobody-to-bill");
    page = await mountInTest(app());
    expect(shown.mine).toMatchObject({ customer: null, isLoading: false, error: { code: "billing_off" } });

    billing = "on";
    signedOut();
    await page.render(app());
    expect(shown.mine).toMatchObject({ customer: null, isLoading: false, error: { code: "signed_out" } });
    expect(shown.plans).toMatchObject({ products: [], isLoading: false, error: { code: "signed_out" } });
    expect(asked).toEqual([]);
  });
});

test("the next person on the tab never sees the last one's plan", async () => {
  signedIn("ann");
  page = await mountInTest(app());
  await take("createCustomer").answer(on("mega"));
  await take("listProducts").answer(sold("mega"));
  await act(async () => void shown.mine.refetch());
  const late = take("createCustomer");

  signedOut();
  await page.render(app());
  expect(shown.mine.customer).toBeNull();
  expect(shown.plans.products).toEqual([]);

  signedIn("ben");
  await page.render(app());
  await late.answer(on("mega"));
  expect(shown.mine).toMatchObject({ customer: null, isLoading: true });
  expect(shown.plans).toMatchObject({ products: [], isLoading: true });
  expect(asked.map(({ by }) => by)).toEqual(["ben", "ben"]);
});

test("a moved or removed member never sees the old workspace's response", async () => {
  signedIn("moved");
  page = await mountInTest(app());
  const previous = take("createCustomer");
  expect(previous.args).toEqual({ expectedWorkspaceId: "workspace-for-moved" });
  workspace = { workspaceId: "other-workspace", name: "Other workspace", canManage: true };
  await page.render(app());
  const current = take("createCustomer");
  expect(current.args).toEqual({ expectedWorkspaceId: "other-workspace" });
  await previous.answer(on("mega"));
  expect(shown.mine.customer).toBeNull();
  await current.answer(on("mini"));
  expect(shown.mine.customer?.products).toMatchObject([{ id: "mini" }]);
  expect(shown.mine.workspace?.canManage).toBe(true);
  workspace = null;
  await page.render(app());
  expect(shown.mine).toMatchObject({ customer: null, isLoading: false, error: { code: "billing_workspace_unavailable" } });
});

test("demotion discards cached manager data before the member's balance arrives", async () => {
  signedIn("demoted");
  page = await mountInTest(app());
  await take("createCustomer").answer(on("mega"));
  await take("listProducts").answer(sold("mega"));
  expect(shown.mine.workspace?.canManage).toBe(true);
  workspace = { workspaceId: "workspace-for-demoted", name: "Same workspace", canManage: false };
  await page.render(app());
  expect(shown.mine).toMatchObject({ customer: null, isLoading: true, workspace: { canManage: false } });
  expect(shown.plans.products).toEqual([]);
  await take("createCustomer").answer(on("mini"));
  expect(shown.mine.customer?.products).toMatchObject([{ id: "mini" }]);
});

test("a refusal is shown, and asking again clears it", async () => {
  signedIn("cat");
  page = await mountInTest(app());
  await take("createCustomer").answer({ data: null, error: { message: "Autumn is down.", code: "internal" }, statusCode: 500 });
  expect(shown.mine).toMatchObject({ customer: null, isLoading: false, error: { code: "internal" } });

  await act(async () => void shown.mine.refetch());
  await take("createCustomer").answer(on("turbo"));
  expect(shown.mine).toMatchObject({ customer: { products: [{ id: "turbo" }] }, error: null });
});

test("an empty billing response is an error, not a free plan or indefinite load", async () => {
  signedIn("no-billing-record");
  page = await mountInTest(app());
  await take("createCustomer").answer({ data: null, error: null });
  expect(shown.mine).toMatchObject({
    customer: null,
    isLoading: false,
    error: { code: "empty_billing_response" },
  });
});

describe("a purchase", () => {
  beforeEach(async () => {
    signedIn("dee");
    page = await mountInTest(app());
    for (const call of asked.splice(0)) await call.answer(call.name === "listProducts" ? sold("mini") : on("mini"));
  });

  test("gets Autumn's own answer, a refusal with its status included", async () => {
    const refused = { data: null, error: { message: "Your card was declined.", code: "card_declined" }, statusCode: 402 };
    const answers = [
      shown.mine.checkout({ productId: "mega" }),
      shown.mine.cancel({ productId: "mini" }),
      shown.mine.openBillingPortal(),
      shown.mine.attach({ productId: "mega" }),
    ];
    expect(asked.map(({ name, args }) => [name, args])).toEqual([
      ["checkout", { productId: "mega", expectedWorkspaceId: "workspace-for-dee" }],
      ["cancel", { productId: "mini", expectedWorkspaceId: "workspace-for-dee" }],
      ["billingPortal", { expectedWorkspaceId: "workspace-for-dee" }],
      ["attach", { productId: "mega", expectedWorkspaceId: "workspace-for-dee" }],
    ]);
    for (const call of asked.splice(0)) await call.answer(refused);
    expect(await Promise.all(answers)).toEqual([refused, refused, refused, refused]);
    expect(asked).toEqual([]);
  });

  test("that got lost is an answer without a status, because it may have gone through", async () => {
    const answer = shown.mine.attach({ productId: "mega" });
    await take("attach").lose();
    expect(await answer).toEqual({
      data: null,
      error: { message: "Connection lost while action was in flight", code: "convex_action_failed" },
    });
  });

  test("brings the plan and the prices up to date", async () => {
    const answer = shown.mine.attach({ productId: "mega" });
    await take("attach").answer({ data: { product_ids: ["mega"] }, error: null });
    expect(names()).toEqual(["createCustomer", "listProducts"]);
    await take("createCustomer").answer(on("mega"));
    await take("listProducts").answer(sold("mega"));
    expect(await answer).toEqual({ data: { product_ids: ["mega"] }, error: null });
    expect(shown.mine.customer?.products).toMatchObject([{ id: "mega" }]);
    expect(page.address()).toBe("/");
  });

  test("that its owner has to confirm opens the page for it", async () => {
    void shown.mine.attach({ productId: "mega" });
    await take("attach").answer({ data: { checkout_url: "https://invoice.stripe.test/i/made-up" }, error: null });
    expect(page.address()).toBe("/i/made-up");
  });
});
