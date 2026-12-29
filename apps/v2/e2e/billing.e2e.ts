import { expect, test } from "./support/fixtures";
import { OUTSIDE_URL } from "./support/server";

test.skip(process.env.E2E_BILLING !== "on", "Requires the local billing stand-in.");

test("a customer returning from checkout sees the confirmed plan", async ({ page, request, signIn }) => {
  const person = await signIn();
  await page.goto("/settings/billing");
  await expect(page.getByText("You're on the free plan.")).toBeVisible();
  await page.getByRole("button", { name: "View plans" }).click();
  const picker = page.getByRole("dialog", { name: "Choose a plan" });
  const mini = picker.locator("article").filter({ has: page.getByAltText("mini plan") });
  await expect(mini.getByRole("button", { name: "Choose plan" })).toBeEnabled();
  await request.put(`${OUTSIDE_URL}/billing-fixture?id=${person.id}`, {
    data: { plan: "mini", confirmAfter: 3 },
  });
  await mini.getByRole("button", { name: "Choose plan" }).click();
  await expect(page).toHaveURL(/\/settings\/billing\?checkout=mini/);
  await expect(page.getByText("Checking your plan after checkout…")).toBeVisible();
  await expect(page.getByText("You're on the free plan.")).not.toBeVisible();
  await expect(page.getByRole("button", { name: "Compare plans" })).toBeVisible();
  await expect(page).toHaveURL(/\/settings\/billing$/);
});

test("a billing outage explains the problem and a retry recovers", async ({ page, request, signIn }) => {
  const person = await signIn();
  const fixture = `${OUTSIDE_URL}/billing-fixture?id=${person.id}`;
  await request.put(fixture, { data: { available: false } });
  await page.goto("/settings/billing");
  await expect(page.getByText("We couldn't load your plan.")).toBeVisible();
  await expect(page.getByText("You're on the free plan.")).not.toBeVisible();
  await request.put(fixture, { data: { plan: "mini" } });
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("button", { name: "Compare plans" })).toBeVisible();
});
