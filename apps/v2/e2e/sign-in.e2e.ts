import { expect, test } from "@playwright/test";

import { visitSignedOut } from "./support/signed-out";

test("a signed-out visitor opens sign-in from the home page", async ({ page }) => {
  await visitSignedOut(page);
  await page.goto("/");

  await page.getByRole("button", { name: "Sign in", exact: true }).click();

  const dialog = page.getByRole("dialog", { name: "Sign in to FES AI" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("textbox", { name: "Email" })).toBeFocused();
  await expect(dialog.getByLabel("Password", { exact: true })).toBeVisible();
});
