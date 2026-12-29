import type { Page } from "@playwright/test";

import { expect, test } from "./support/fixtures";

/* The workspace key card. With the switch off, which is how CI runs, the
   page is the same as before. Saving a key needs E2E_COMPANY_KEY=on. */

const title = (page: Page, name: string) => page.getByRole("heading", { level: 1, name });
const field = (page: Page) => page.getByLabel("Workspace API key");

test("the workspace key stays hidden while the switch is off", async ({ page, signIn }) => {
  test.skip(process.env.E2E_COMPANY_KEY === "on", "This run has the switch on.");
  await signIn();
  await page.goto("/settings/workspace");
  await expect(title(page, "Workspace")).toBeVisible();
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Rivera Restaurants");
  await expect(page.getByText("Workspace key")).toHaveCount(0);
});

test.describe("with the switch on", () => {
  test.skip(process.env.E2E_COMPANY_KEY !== "on", "Needs E2E_COMPANY_KEY=on, so an owner can save a key.");

  test("an owner saves, replaces, and removes the workspace key without the key coming back", async ({
    page,
    signIn,
  }) => {
    await signIn();
    await page.goto("/settings/workspace");
    await expect(page.getByText("Workspace key")).toBeVisible();
    await expect(page.getByText("when they don't have their own")).toBeVisible();

    await field(page).fill("workspace-key-0001");
    await page.getByRole("button", { name: "Save key" }).click();
    await expect(page.getByText("Ends in 0001")).toBeVisible();
    await expect(page.getByText("Added by Sam Rivera")).toBeVisible();
    await expect(page.getByText("workspace-key-0001")).toHaveCount(0);
    await expect(field(page)).toBeHidden();

    await page.getByRole("button", { name: "Replace workspace key" }).click();
    await field(page).fill("refused-key-0002");
    await page.getByRole("button", { name: "Replace key", exact: true }).click();
    await expect(page.getByRole("alert").filter({ hasText: "OpenRouter didn't accept that key." })).toBeVisible();
    await expect(page.getByText("Ends in 0001")).toBeVisible();

    await field(page).fill("workspace-key-0004");
    await page.getByRole("button", { name: "Replace key", exact: true }).click();
    await expect(page.getByText("Ends in 0004")).toBeVisible();
    await expect(page.getByText("workspace-key-0004")).toHaveCount(0);

    await page.getByRole("button", { name: "Remove workspace key" }).click();
    await page.getByRole("button", { name: "Remove?" }).click();
    await expect(page.getByText("Ends in 0004")).toHaveCount(0);
    await expect(field(page)).toBeVisible();
    await expect(page.getByText("workspace-key-0004")).toHaveCount(0);
  });

  test("a member never opens the workspace key", async ({ page, signIn }) => {
    await signIn({ seat: "member" });
    await page.goto("/settings/workspace");
    await expect(title(page, "Preferences")).toBeVisible();
    await expect(page.getByText("Workspace key")).toHaveCount(0);
  });
});
