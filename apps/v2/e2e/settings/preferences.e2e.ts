import { expect, test } from "../support/fixtures";

test("the old Personalization address opens Preferences, with what both pages had", async ({ page, signIn }) => {
  await signIn();
  await page.goto("/settings/personalization");
  await expect(page).toHaveURL("/settings");
  await expect(page.getByRole("heading", { level: 1, name: "Preferences" })).toBeVisible();

  for (const name of ["Theme", "Accent color", "Units"]) {
    await expect(page.getByRole("radiogroup", { name })).toBeVisible();
  }
  for (const name of ["Background color", "Home suggestions", "Show stats", "Ask about long pastes"]) {
    await expect(page.getByRole("switch", { name })).toBeVisible();
  }
  await expect(page.getByRole("switch", { name: "Show Orders in the menu" })).toBeVisible();
  await expect(page.getByLabel("Instructions for FES AI")).toBeVisible();
});

test("Reset colors puts back the colors and nothing else", async ({ page, signIn }) => {
  await signIn();
  await page.goto("/settings");
  const app = page.locator("html");
  const reset = page.getByRole("button", { name: "Reset" });
  const suggestions = page.getByRole("switch", { name: "Home suggestions" });
  await expect(reset).toBeDisabled();

  await suggestions.click();
  await page.getByRole("radio", { name: "Ocean" }).click();
  await page.getByRole("switch", { name: "Background color" }).click();
  await expect(app).toHaveAttribute("data-accent", "ocean");
  await expect(app).toHaveAttribute("data-tinted");

  await reset.click();
  await expect(app).not.toHaveAttribute("data-accent");
  await expect(app).not.toHaveAttribute("data-tinted");
  await expect(reset).toBeDisabled();
  await expect(suggestions).not.toBeChecked();
});
