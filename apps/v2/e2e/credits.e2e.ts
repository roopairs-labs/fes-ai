import { api } from "@whirl/backend/convex/_generated/api";

import { elsewhere } from "./settings/helpers";
import { expect, test } from "./support/fixtures";
import { baseURL, OUTSIDE_URL } from "./support/server";

test.skip(process.env.E2E_BILLING !== "on", "Requires the local billing stand-in.");

const fixture = (id: string) => `${OUTSIDE_URL}/billing-fixture?id=${encodeURIComponent(id)}`;
const creditsPath = "/settings/extra-usage";
const checkoutPath = "**/c/pay/local-credits-fixture";

test("checkout waits for a confirmed credit balance before allowing another purchase", async ({ page, request, signIn }) => {
  const person = await signIn();
  const account = fixture(person.id);
  await request.put(account, { data: { plan: "mini" } });
  await page.route(checkoutPath, async (route) => {
    const { creditsCheckout } = await (await request.get(account)).json();
    expect(creditsCheckout).toEqual({ amount: 5, returnUrl: `${baseURL}${creditsPath}?checkout=credits` });
    await route.fulfill({
      contentType: "text/html",
      body: `<a href="${baseURL}${creditsPath}?checkout=credits">Return to FES AI</a>`,
    });
  });
  await page.goto(creditsPath);
  await expect(page.getByText("No balance yet. Add some below.")).toBeVisible();
  await page.getByRole("button", { name: "$5", exact: true }).click();
  await page.getByRole("button", { name: "Continue to checkout · $5.00" }).click();
  await page.getByRole("link", { name: "Return to FES AI" }).click();
  await expect(page).toHaveURL(/\/settings\/extra-usage\?checkout=credits/);
  await expect(page.getByText("Checking your credit balance after checkout…")).toBeVisible();
  await expect(page.getByText("Your credit balance is up to date.")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Continue to checkout/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Check balance" })).toBeVisible({ timeout: 12_000 });
  await expect(page.getByText(/haven.t confirmed new credits yet/)).toBeVisible();

  await request.put(account, { data: { plan: "mini", creditsGranted: 5, balances: { extra_usage: 5 } } });
  await page.getByRole("button", { name: "Check balance" }).click();
  await expect(page.getByText("Your credit balance is up to date.")).toBeVisible();
  await expect(page.getByText("$5.00", { exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/settings\/extra-usage$/);
});

test("a failed checkout can be retried and low or empty credits are announced", async ({ page, request, signIn }) => {
  const person = await signIn();
  const account = fixture(person.id);
  await request.put(account, { data: { plan: "mini", checkoutAvailable: false, creditsGranted: 5, balances: { extra_usage: 1 } } });
  await page.goto(creditsPath);
  await expect(page.getByText("You have 20% or less of your purchased credits left.")).toBeVisible();
  const buy = page.getByRole("button", { name: /Continue to checkout/ });
  await buy.click();
  await expect(page.getByRole("alert").filter({ hasText: /couldn.t open secure checkout/i })).toBeVisible();
  await expect(buy).toBeEnabled();
  expect((await (await request.get(account)).json()).extra_usage).toBe(1);

  await request.put(account, { data: { plan: "mini", creditsGranted: 5 } });
  await page.reload();
  await expect(page.getByText(/you.re out of credits/i)).toBeVisible();
  await expect(buy).toBeEnabled();
});

test("Billing announces loading rather than inventing a free balance", async ({ page, request, signIn }) => {
  const person = await signIn();
  await request.put(fixture(person.id), { data: { plan: "mini", readDelayMs: 2_500 } });
  await page.goto("/settings/billing", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("status").filter({ hasText: "Loading your billing balance…" })).toBeVisible({ timeout: 1_000 });
  await expect(page.getByText("You're on the free plan.")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Compare plans" })).toBeVisible();
});

test("usage shows confirmed included and credit spend, and keeps own-key replies distinct", async ({
  browserName, page, request, setReply, signIn,
}) => {
  const person = await signIn();
  const account = fixture(person.id);
  await request.put(account, { data: { plan: "mini", balances: { usage: 0.01, extra_usage: 5 } } });
  const split = `Split funded reply ${browserName}`;
  await setReply({ to: split, steps: [{ text: "The allowance and credits both paid.", cost: 0.04 }] });
  await page.goto("/");
  await page.getByPlaceholder("Ask anything").fill(split);
  await page.getByPlaceholder("Ask anything").press("Enter");
  await expect(page.getByText("The allowance and credits both paid.")).toBeVisible();
  await expect.poll(async () => (await (await request.get(account)).json()).extra_usage).toBeCloseTo(4.97);
  await page.goto("/settings/usage");
  const mixed = page.getByRole("listitem").filter({ hasText: "Included plan" });
  await expect(mixed.getByText("Included plan")).toBeVisible();
  await expect(mixed.getByText("Credits")).toBeVisible();
  await expect(mixed.getByText("$0.01")).toBeVisible();
  await expect(mixed.getByText("$0.03")).toBeVisible();

  const backend = await elsewhere(person);
  await backend.action(api.modelKeys.manage.save, { provider: "openrouter", apiKey: `credits-fixture-key-${browserName}` });
  const personal = `Personal funded reply ${browserName}`;
  await setReply({ to: personal, steps: [{ text: "Only my key paid for this reply.", cost: 0.04 }] });
  await page.goto("/");
  await page.getByPlaceholder("Ask anything").fill(personal);
  await page.getByPlaceholder("Ask anything").press("Enter");
  await expect(page.getByText("Only my key paid for this reply.")).toBeVisible();
  await page.goto("/settings/usage");
  await expect(page.getByRole("listitem").filter({ hasText: "Own key" })).toBeVisible();
  expect((await (await request.get(account)).json()).extra_usage).toBeCloseTo(4.97);
});
