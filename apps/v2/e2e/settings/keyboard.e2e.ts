import type { Page } from "@playwright/test";

import { expect, test } from "../support/fixtures";

/* Settings without a mouse, and what a screen reader hears. */

const picked = (page: Page, group: string) =>
  page.getByRole("radiogroup", { name: group }).getByRole("radio", { checked: true });

test("arrow keys pick a theme and a color, and each is one Tab stop", async ({ page, signIn }) => {
  await signIn();
  await page.goto("/settings");
  const app = page.locator("html");
  await picked(page, "Theme").focus();
  await page.keyboard.press("ArrowLeft");
  await expect(picked(page, "Theme")).toHaveText("Dark");
  await expect(picked(page, "Theme")).toBeFocused();
  await expect(app).toHaveClass(/dark/);

  await page.keyboard.press("Tab");
  await expect(picked(page, "Accent color")).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(app).toHaveAttribute("data-accent");
  await expect(picked(page, "Accent color")).toBeFocused();

  await page.keyboard.press("Tab");
  await expect(page.getByRole("switch", { name: "Background color" })).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(picked(page, "Accent color")).toBeFocused();
});

test.describe("with a key saved", () => {
  const trash = (page: Page) => page.getByRole("button", { name: "Remove OpenRouter key" });
  const question = (page: Page) => page.getByRole("button", { name: "Remove?" });
  const key = (page: Page) => page.getByText("Ends in 0001 · Working");

  test.beforeEach(async ({ page, signIn }) => {
    await signIn();
    await page.goto("/settings/models");
    await page.getByRole("button", { name: "Advanced" }).click();
    await page.getByLabel("OpenRouter API key").fill("first-key-0001");
    await page.getByRole("button", { name: "Save key" }).click();
    await expect(key(page)).toBeVisible();
  });

  test("the question whether to remove it waits for an answer", async ({ page }) => {
    await trash(page).press("Enter");
    await expect(question(page)).toBeFocused();
    /* It used to turn back into the trash can after 3.5 seconds. */
    await page.waitForTimeout(4_000);
    await page.keyboard.press("Enter");
    await expect(key(page)).toBeHidden();
    await expect(page.getByLabel("OpenRouter API key")).toBeVisible();
  });

  test("the question goes once you move on, and the key stays", async ({ page }) => {
    for (const moveOn of [
      () => page.keyboard.press("Escape"),
      () => page.keyboard.press("Tab"),
      () => page.getByRole("heading", { level: 1 }).click(),
    ]) {
      await trash(page).click();
      await expect(question(page)).toBeVisible();
      await moveOn();
      await expect(trash(page)).toBeVisible();
    }
    await expect(page).toHaveURL("/settings/models");
    await expect(key(page)).toBeVisible();
  });
});

test("a search says how many models match", async ({ page, signIn }) => {
  await signIn();
  await page.goto("/settings/models");
  const search = page.getByPlaceholder("Search models…");
  const said = page.getByRole("status").filter({ hasText: "match" });

  await search.fill("claude");
  await expect(said).toHaveText(/^\d+ models match “claude”\.$/);
  await expect(page.getByRole("switch")).toHaveCount(parseInt(await said.innerText()));

  await search.fill("zzz");
  await expect(said).toHaveText("No models match “zzz”.");
  await search.fill("");
  await expect(said).toHaveCount(0);
});

test("your photo has one Tab stop, and it opens the file picker", async ({ page, signIn }) => {
  await signIn();
  await page.goto("/settings/account");
  const change = page.getByRole("button", { name: "Change photo" });
  await expect(change).toBeVisible();
  await expect(page.locator("input[type=file]")).toBeHidden();

  const picker = page.waitForEvent("filechooser");
  await change.press("Enter");
  expect((await picker).isMultiple()).toBe(false);
});
