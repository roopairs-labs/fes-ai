import { expect, test, type Page } from "@playwright/test";

import { visitSignedOut } from "./support/signed-out";

const email = (page: Page) => page.getByRole("textbox", { name: "Email" });

test("sign-in has an address of its own", async ({ page }) => {
  await visitSignedOut(page);
  await page.goto("/sign-in");

  await expect(page.getByRole("heading", { name: "Welcome back" })).toBeVisible();
  await expect(page).toHaveTitle("Sign in · FES AI");
  await expect(email(page)).toBeFocused();
});

test("sign-in and sign-up lead to each other, and Back returns", async ({ page }) => {
  await visitSignedOut(page);
  await page.goto("/sign-in");

  await page.getByRole("button", { name: "Sign up" }).click();
  await expect(page).toHaveURL("/sign-up");
  await expect(page.getByRole("heading", { name: "Create your account" })).toBeVisible();
  await expect(page).toHaveTitle("Sign up · FES AI");
  await expect(email(page)).toBeFocused();

  await page.goBack();
  await expect(page).toHaveURL("/sign-in");
  await expect(page.getByRole("heading", { name: "Welcome back" })).toBeVisible();
});

test("/login and /signup open the same pages", async ({ page }) => {
  await visitSignedOut(page);
  await page.goto("/login");
  await expect(page).toHaveURL("/sign-in");
  await page.goto("/signup");
  await expect(page).toHaveURL("/sign-up");
});

test("says so when Clerk can't be reached", async ({ page }) => {
  await page.clock.install();
  await page.route(/\/clerk(\.browser)?\.js/, (route) => route.abort());
  await page.goto("/sign-in");

  /* The page starts its wait once it has hydrated, which can be after the clock
     first moves on. */
  await expect(async () => {
    await page.clock.runFor(10_000);
    await expect(page.getByText("Check your connection and try again.")).toBeVisible({ timeout: 500 });
  }).toPass();
  await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
});
