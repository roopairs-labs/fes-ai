import type { Page } from "@playwright/test";
import { api } from "@whirl/backend/convex/_generated/api";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";

import { elsewhere } from "./settings/helpers";
import { billingAccount, billingCustomerId } from "./support/billing";
import { expect, test } from "./support/fixtures";
import { baseURL } from "./support/server";

test.skip(process.env.E2E_BILLING !== "on", "Requires the local billing stand-in.");

const SHARED = { plan: "mini", creditsGranted: 5, balances: { usage: 0.5, extra_usage: 3 } };
const PLAN_BUTTONS = /^(View plans|Compare plans|Manage billing|Cancel)$/;
const creditsPath = "/settings/extra-usage";

async function showsPlanBalance(page: Page, left: string) {
  await page.goto("/settings/billing");
  await expect(page.getByRole("main").getByText(left)).toBeVisible();
}

async function showsCredits(page: Page, amount: string) {
  await page.goto(creditsPath);
  await expect(page.getByRole("main").getByText(amount, { exact: true })).toBeVisible();
}

test("two people in a workspace share its balances, and a member can only look", async ({
  page, request, signIn, signInElsewhere,
}) => {
  const owner = await signIn();
  const member = await signInElsewhere({ seat: "member", workspaceId: owner.workspaceId! });
  const account = billingAccount(request, billingCustomerId(owner));
  await account.set(SHARED);

  await showsPlanBalance(page, "50% left");
  await expect(page.getByRole("button", { name: "Compare plans" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Manage billing" })).toBeVisible();
  await page.getByRole("button", { name: "Compare plans" }).click();
  await expect(page.getByRole("dialog").getByText("$9.25", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await showsPlanBalance(member.page, "50% left");
  await expect(member.page.getByRole("button", { name: PLAN_BUTTONS })).toHaveCount(0);
  await expect(member.page.getByRole("main").getByText("Active", { exact: true })).toHaveCount(0);

  await showsCredits(page, "$3.00");
  await expect(page.getByRole("button", { name: /Continue to checkout/ })).toBeVisible();
  await showsCredits(member.page, "$3.00");
  await expect(member.page.getByRole("button", { name: /Continue to checkout/ })).toHaveCount(0);
  await expect(member.page.getByRole("button", { name: "$5", exact: true })).toHaveCount(0);
  await expect(member.page.getByLabel("Custom amount in dollars")).toHaveCount(0);

  await account.set({ ...SHARED, balances: { usage: 0.25, extra_usage: 2 } });
  for (const someone of [page, member.page]) {
    await showsPlanBalance(someone, "25% left");
    await showsCredits(someone, "$2.00");
  }
  expect(await billingAccount(request, member.person.id).read()).toBeNull();
});

for (const seat of ["owner", "admin"] as const) {
  test(`the ${seat} can open the billing portal and buy credits for the workspace`, async ({ page, request, signIn }) => {
    const account = billingAccount(request, billingCustomerId(await signIn({ seat })));
    await account.set(SHARED);
    await page.route("**/p/session/local-portal-fixture", (route) =>
      route.fulfill({ contentType: "text/html", body: "The billing portal" }),
    );
    await page.route("**/c/pay/local-credits-fixture", (route) =>
      route.fulfill({ contentType: "text/html", body: "Secure checkout" }),
    );

    await showsPlanBalance(page, "50% left");
    await expect(page.getByRole("button", { name: "Cancel", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Manage billing" }).click();
    await expect(page.getByText("The billing portal")).toBeVisible();
    expect(await account.read()).toMatchObject({ portals: 1 });

    await showsCredits(page, "$3.00");
    await page.getByRole("button", { name: "Continue to checkout · $10.00" }).click();
    await expect(page.getByText("Secure checkout")).toBeVisible();
    expect((await account.read()).creditsCheckout).toEqual({
      amount: 10,
      returnUrl: `${baseURL}${creditsPath}?checkout=credits`,
    });
  });
}

test("the server refuses a member who asks to buy, cancel or open the portal", async ({ addPerson, request }) => {
  const member = await addPerson({ seat: "member" });
  const account = billingAccount(request, billingCustomerId(member));
  await account.set(SHARED);
  const backend = await elsewhere(member);
  const expectedWorkspaceId = member.workspaceId as Id<"workspaces">;
  const attempts: Record<string, () => Promise<unknown>> = {
    portal: () => backend.action(api.autumn.billingPortal, { expectedWorkspaceId }),
    checkout: () => backend.action(api.autumn.checkout, { productId: "turbo", expectedWorkspaceId }),
    attach: () => backend.action(api.autumn.attach, { productId: "turbo", expectedWorkspaceId }),
    cancel: () => backend.action(api.autumn.cancel, { productId: "mini", expectedWorkspaceId }),
    credits: () => backend.action(api.billing.creditsCheckout.start, { amount: 5, expectedWorkspaceId }),
  };

  for (const [name, attempt] of Object.entries(attempts)) {
    await expect.soft(attempt(), `${name} should be refused`).rejects.toMatchObject({
      data: { code: "BILLING_MANAGER_REQUIRED" },
    });
  }
  const after = await account.read();
  expect(after).toMatchObject({ portals: 0, checkouts: 0, attaches: 0, cancels: 0 });
  expect(after.creditsCheckout).toBeUndefined();
});

test("someone with no seat cannot render workspace billing", async ({ page, signIn }) => {
  await signIn({ seat: "none" });
  await page.goto("/settings/billing");
  await expect(page.getByRole("heading", { name: "Request access" })).toBeVisible();
  await expect(page.getByRole("button", { name: PLAN_BUTTONS })).toHaveCount(0);
});

test("two people replying at once each pay once from the workspace", async ({
  browserName, page, request, setReply, signIn, signInElsewhere,
}) => {
  const owner = await signIn();
  const member = await signInElsewhere({ seat: "member", workspaceId: owner.workspaceId! });
  const account = billingAccount(request, billingCustomerId(owner));
  await account.set({ plan: "mini", balances: { usage: 1 } });
  const replies = [
    { page, to: `The owner asks beside a teammate ${browserName}`, text: "The owner's answer.", cost: 0.03 },
    { page: member.page, to: `The member asks beside a teammate ${browserName}`, text: "The member's answer.", cost: 0.02 },
  ];
  for (const { to, text, cost } of replies) {
    await setReply({ to, steps: [{ text, cost, wait: 5_000 }] });
  }
  await Promise.all(replies.map((reply) => reply.page.goto("/")));

  await Promise.all(replies.map(async (reply) => {
    const composer = reply.page.getByPlaceholder("Ask anything");
    await composer.fill(reply.to);
    await composer.press("Enter");
  }));
  await expect.poll(account.read).toMatchObject({ holds: 2, activeHolds: 2 });

  for (const reply of replies) await expect(reply.page.getByText(reply.text)).toBeVisible();
  /* What a reply costs beyond its hold is charged separately, a moment later. */
  await expect.poll(async () => (await account.read()).usage).toBeCloseTo(0.95);
  expect(await account.read()).toMatchObject({ holds: 2, confirms: 2, releases: 0, activeHolds: 0 });
  for (const person of [owner, member.person]) {
    expect(await billingAccount(request, person.id).read()).toBeNull();
  }
});
