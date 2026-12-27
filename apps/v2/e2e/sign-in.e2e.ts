import { expect, test } from "./support/fixtures";

test("a signed-out visitor opens sign-in from the home page", async ({ page }) => {
  await page.goto("/");

  await page.getByRole("button", { name: "Sign in", exact: true }).click();

  const dialog = page.getByRole("dialog", { name: "Sign in to FES AI" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("textbox", { name: "Email" })).toBeFocused();
  await expect(dialog.getByLabel("Password", { exact: true })).toBeVisible();
});
