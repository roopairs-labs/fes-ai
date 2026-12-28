import type { Page } from "@playwright/test";

import { expect, test } from "../support/fixtures";

/* Swapping a working OpenRouter key for another one, in Settings > Models >
   Advanced. What OpenRouter says about a key is in the key (support/model.ts). */

const advanced = (page: Page) => page.getByRole("button", { name: "Advanced" });
const field = (page: Page) => page.getByLabel("OpenRouter API key");
const replace = (page: Page) => page.getByRole("button", { name: "Replace OpenRouter key" });
const submit = (page: Page) => page.getByRole("button", { name: "Replace key", exact: true });
const popUps = (page: Page) => page.getByRole("region", { name: "Notifications" }).getByRole("group");

test.beforeEach(async ({ page, signIn }) => {
  await signIn();
  await page.goto("/settings/models");
  await advanced(page).click();
  await field(page).fill("first-key-0001");
  await page.getByRole("button", { name: "Save key" }).click();
  await expect(page.getByText("Ends in 0001 · Working")).toBeVisible();
  await expect(field(page)).toBeHidden();
});

test("saving a first key leaves the cursor on Replace", async ({ page }) => {
  await expect(replace(page)).toBeFocused();
});

test("the old key stays until OpenRouter accepts the new one", async ({ page }) => {
  await replace(page).click();
  await expect(field(page)).toBeFocused();

  for (const [key, answer] of [
    ["refused-key-0002", "OpenRouter didn't accept that key."],
    ["outage-key-0003", "Couldn't reach OpenRouter to check that key, so we kept your current one."],
  ]) {
    await field(page).fill(key);
    await field(page).press("Enter");
    await expect(page.getByRole("alert").filter({ hasText: answer })).toBeVisible();
    await expect(page.getByText("Ends in 0001 · Working")).toBeVisible();
    await expect(field(page)).toBeFocused();
  }

  await field(page).fill("second-key-0004");
  await submit(page).click();
  await expect(page.getByText("Ends in 0004 · Working")).toBeVisible();
  await expect(field(page)).toBeHidden();
  await expect(replace(page)).toBeFocused();
  expect(await popUps(page).count()).toBe(0);
});

test("Cancel and Escape put the card back and forget what was typed", async ({ page }) => {
  for (const giveUp of [
    () => page.getByRole("button", { name: "Cancel" }).click(),
    () => field(page).press("Escape"),
  ]) {
    await replace(page).click();
    await expect(field(page)).toHaveValue("");
    await field(page).fill("second-key-0002");
    await giveUp();
    await expect(field(page)).toBeHidden();
    await expect(replace(page)).toBeFocused();
  }
  await expect(page).toHaveURL(/\/settings\/models/);
  await expect(page.getByText("Ends in 0001 · Working")).toBeVisible();
});

test("Cancel after a refusal says nothing more about it", async ({ page }) => {
  await replace(page).click();
  await field(page).fill("refused-key-0002");
  await submit(page).click();
  await expect(page.getByRole("alert").filter({ hasText: "OpenRouter didn't accept that key." })).toBeVisible();

  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(replace(page)).toBeFocused();
  expect(await popUps(page).count()).toBe(0);
});

test("a key that was typed but not saved goes when Settings closes", async ({ page }) => {
  await replace(page).click();
  await field(page).fill("second-key-0002");
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(page.getByPlaceholder("Ask anything")).toBeVisible();
  await expect(page.locator("input[type=password]")).toHaveCount(0);

  /* The Models page fades out first. Once it's gone, it comes back as new,
     with Advanced closed. */
  await expect(page.getByText("Ends in 0001")).toHaveCount(0);
  await page.goBack();
  await advanced(page).click();
  await expect(replace(page)).toBeVisible();
  await expect(field(page)).toBeHidden();
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 700 } });

  test("the field and what OpenRouter said about the key are on screen", async ({ page }) => {
    await replace(page).click();
    await expect(page.getByText("Get a key at openrouter.ai/keys")).toBeInViewport({ ratio: 1 });
    await field(page).fill("refused-key-0002");
    await submit(page).click();
    const answer = page.getByRole("alert").filter({ hasText: "OpenRouter didn't accept that key." });
    await expect(answer).toBeInViewport({ ratio: 1 });
  });
});
