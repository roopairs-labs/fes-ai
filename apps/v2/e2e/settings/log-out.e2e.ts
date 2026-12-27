import type { Page } from "@playwright/test";

import { expect, test } from "../support/fixtures";

/** The next sign-out doesn't get through, as without a connection. */
const failOnce = (page: Page) => page.route("**/sign-out", (route) => route.abort(), { times: 1 });

async function saysTheyAreStillSignedIn(page: Page) {
  await expect(page.getByRole("heading", { name: "Couldn't sign you out" })).toBeVisible();
  await expect(page.getByText("You're still signed in. Check your connection and try again.")).toBeVisible();
}

test("Log out in Account says so when it fails, and works the next time", async ({ page, signIn }) => {
  await signIn();
  await page.goto("/settings/account");
  const logOut = page.getByRole("main").getByRole("button", { name: "Log out" });
  await expect(logOut).toBeVisible();
  await failOnce(page);

  await logOut.click();
  await saysTheyAreStillSignedIn(page);
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
});

test("Log out in the account menu says so when it fails, and they can stay", async ({ page, signIn }) => {
  await signIn();
  await page.goto("/");
  const box = page.getByPlaceholder("Ask anything");
  await box.fill("Half a question");
  const menu = page.getByRole("button", { name: /Sam Rivera/ });
  await menu.click();
  await failOnce(page);

  await page.getByRole("menuitem", { name: "Log out" }).click();
  await saysTheyAreStillSignedIn(page);
  await page.getByRole("button", { name: "Stay signed in" }).click();
  await expect(menu).toBeVisible();
  await expect(box).toHaveValue("Half a question");
});

test("Log out without a connection says so without asking, and they can carry on", async ({
  page,
  context,
  signIn,
}) => {
  await signIn();
  await page.goto("/");
  const box = page.getByPlaceholder("Ask anything");
  await box.fill("Half a question");
  const menu = page.getByRole("button", { name: /Sam Rivera/ });
  await menu.click();
  let asked = 0;
  await page.route("**/sign-out", (route) => {
    asked += 1;
    return route.continue();
  });
  await context.setOffline(true);

  await page.getByRole("menuitem", { name: "Log out" }).click();
  await saysTheyAreStillSignedIn(page);
  expect(asked).toBe(0);
  await page.getByRole("button", { name: "Stay signed in" }).click();
  await expect(menu).toBeVisible();
  await expect(box).toHaveValue("Half a question");
});
