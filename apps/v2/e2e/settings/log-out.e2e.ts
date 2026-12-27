import type { Page } from "@playwright/test";

import { expect, test } from "../support/fixtures";

const failure = (page: Page) => page.getByText("Couldn't log you out. Try again.");

/** The next try fails, as it does without a connection. */
const failOnce = (page: Page) =>
  page.evaluate(() => {
    const { Clerk: clerk } = window as unknown as { Clerk: { signOut: () => Promise<void> } };
    const { signOut } = clerk;
    clerk.signOut = async () => {
      clerk.signOut = signOut;
      throw new TypeError("Failed to fetch");
    };
  });

test("Log out in Account says so when it fails, and works the next time", async ({ page, signIn }) => {
  await signIn();
  await page.goto("/settings/account");
  const logOut = page.getByRole("main").getByRole("button", { name: "Log out" });
  await expect(logOut).toBeVisible();
  await failOnce(page);

  await logOut.click();
  await expect(failure(page)).toBeVisible();

  await logOut.click();
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
});

test("Log out in the account menu says so when it fails", async ({ page, signIn }) => {
  await signIn();
  await page.goto("/");
  const menu = page.getByRole("button", { name: /Sam Rivera/ });
  await expect(menu).toBeVisible();
  await failOnce(page);

  await menu.click();
  await page.getByRole("menuitem", { name: "Log out" }).click();
  await expect(failure(page)).toBeVisible();
  await expect(menu).toBeVisible();
});
