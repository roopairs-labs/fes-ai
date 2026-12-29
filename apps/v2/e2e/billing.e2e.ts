import { billingAccount, billingCustomerId } from "./support/billing";
import { expect, test } from "./support/fixtures";

test.skip(process.env.E2E_BILLING !== "on", "Requires the local billing stand-in.");

test("a customer returning from checkout sees the confirmed plan", async ({ page, request, signIn }) => {
  const account = billingAccount(request, billingCustomerId(await signIn()));
  await page.goto("/settings/billing");
  await expect(page.getByText("You're on the free plan.")).toBeVisible();
  await page.getByRole("button", { name: "View plans" }).click();
  const picker = page.getByRole("dialog", { name: "Choose a plan" });
  const mini = picker.locator("article").filter({ has: page.getByAltText("mini plan") });
  await expect(mini.getByRole("button", { name: "Choose plan" })).toBeEnabled();
  await account.set({ plan: "mini", confirmAfter: 3 });
  await mini.getByRole("button", { name: "Choose plan" }).click();
  await expect(page).toHaveURL(/\/settings\/billing\?checkout=mini/);
  await expect(page.getByText("Checking your plan after checkout…")).toBeVisible();
  await expect(page.getByText("You're on the free plan.")).not.toBeVisible();
  await expect(page.getByRole("button", { name: "Compare plans" })).toBeVisible();
  await expect(page).toHaveURL(/\/settings\/billing$/);
});

test("a billing outage explains the problem and a retry recovers", async ({ page, request, signIn }) => {
  const account = billingAccount(request, billingCustomerId(await signIn()));
  await account.set({ available: false });
  await page.goto("/settings/billing");
  await expect(page.getByText("We couldn't load your workspace plan.")).toBeVisible();
  await expect(page.getByText("You're on the free plan.")).not.toBeVisible();
  await account.set({ plan: "mini" });
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("button", { name: "Compare plans" })).toBeVisible();
});
