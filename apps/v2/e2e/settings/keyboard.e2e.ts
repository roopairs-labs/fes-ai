import type { Page } from "@playwright/test";
import { api } from "@whirl/backend/convex/_generated/api";

import { expect, test } from "../support/fixtures";
import { clickAway, elsewhere } from "./helpers";

/* Settings without a mouse, and what a screen reader hears. */

const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };

const picked = (page: Page, group: string) =>
  page.getByRole("radiogroup", { name: group }).getByRole("radio", { checked: true });

test("arrow keys pick a theme, a color and units, and each is one Tab stop", async ({ page, signIn }) => {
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
  await expect(app).toHaveAttribute("data-accent", "graphite");
  await expect(picked(page, "Accent color")).toBeFocused();

  await page.keyboard.press("Tab");
  await expect(page.getByRole("switch", { name: "Background color" })).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(picked(page, "Accent color")).toBeFocused();

  await picked(page, "Units").focus();
  await page.keyboard.press("ArrowRight");
  await expect(picked(page, "Units")).toHaveText("Metric");
  await expect(picked(page, "Units")).toBeFocused();
});

test("Tab goes to what's picked after a reload, and after Reset", async ({ page, signIn }) => {
  await signIn();
  await page.goto("/settings");
  await page.getByRole("radio", { name: "Dark" }).click();
  await page.getByRole("radio", { name: "Ocean" }).click();
  await page.reload();
  await expect(picked(page, "Accent color")).toHaveAccessibleName("Ocean");

  const background = page.getByRole("switch", { name: "Background color" });
  await background.focus();
  await page.keyboard.press("Shift+Tab");
  await expect(picked(page, "Accent color")).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(picked(page, "Theme")).toHaveText("Dark");
  await expect(picked(page, "Theme")).toBeFocused();

  await page.getByRole("button", { name: "Reset" }).click();
  await expect(picked(page, "Accent color")).toHaveAccessibleName("FES green");
  await background.focus();
  await page.keyboard.press("Shift+Tab");
  await expect(picked(page, "Accent color")).toBeFocused();
});

test("arrow keys pick what a new agent may do", async ({ page, signIn }) => {
  await signIn();
  await page.goto("/agents");
  await page.getByRole("button", { name: "New agent" }).click();
  await picked(page, "Permissions").focus();
  await page.keyboard.press("ArrowRight");
  await expect(picked(page, "Permissions")).toHaveText("Asks before actions");
  await expect(picked(page, "Permissions")).toBeFocused();
});

test("arrow keys pick how to sign in to a custom server", async ({ page, signIn }) => {
  await signIn();
  await page.goto("/integrations");
  await page.getByRole("button", { name: /^Advanced/ }).click();
  await page.getByRole("button", { name: "Add server" }).click();
  await picked(page, "Authentication mode").focus();
  await page.keyboard.press("ArrowRight");
  await expect(picked(page, "Authentication mode")).toHaveText("OAuth");
  await expect(picked(page, "Authentication mode")).toBeFocused();
  await expect(page.getByText(/^Save the server, then click Connect/)).toBeVisible();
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
      () => clickAway(page),
    ]) {
      await trash(page).click();
      await expect(question(page)).toBeVisible();
      await moveOn();
      await expect(trash(page)).toBeVisible();
    }
    await expect(page).toHaveURL("/settings/models");
    await expect(key(page)).toBeVisible();
  });

  test("Escape on top of it closes the search and leaves the question", async ({ page }) => {
    await page.getByRole("button", { name: "Remove OpenRouter key" }).press("Enter");
    await page.keyboard.press("ControlOrMeta+k");
    const search = page.getByRole("dialog", { name: "Search chats" });
    await expect(search.getByRole("textbox")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(search).toBeHidden();
    await expect(question(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(question(page)).toHaveCount(0);
    await expect(page).toHaveURL("/settings/models");
  });

  test("the button beside the question works on the first click", async ({ page }) => {
    await trash(page).click();
    await expect(question(page)).toBeVisible();
    /* Its left edge, which moves away once the question is a trash can again. */
    await page.getByRole("button", { name: "Replace OpenRouter key" }).click({ position: { x: 6, y: 14 } });
    await expect(page.getByRole("button", { name: "Replace key", exact: true })).toBeVisible();
    await expect(trash(page)).toBeVisible();
  });
});

test("the question is gone after leaving the page and coming back", async ({ page, signIn }) => {
  const owner = await elsewhere(await signIn());
  await owner.mutation(api.mcpServers.addServer, { name: "Tracker", url: "https://route.e2e.invalid/mcp" });
  await page.goto("/");
  await page.getByRole("button", { name: "Integrations", exact: true }).click();
  await page.getByRole("button", { name: /^Advanced/ }).click();
  const remove = page.getByRole("button", { name: "Remove Tracker" });
  const question = page.getByRole("button", { name: "Remove?" });
  await remove.press("Enter");
  await expect(question).toBeVisible();

  await page.goBack();
  await expect(page).toHaveURL("/");
  await page.goForward();
  await expect(remove).toBeVisible();
  await expect(question).toHaveCount(0);
});

test("a search says how many models match", async ({ page, signIn }) => {
  await signIn();
  await page.goto("/settings/models");
  const search = page.getByPlaceholder("Search models…");
  const said = page.getByRole("status").filter({ hasText: "match" });
  const outline = () => search.locator("..").evaluate((row) => getComputedStyle(row).boxShadow);

  await expect.poll(outline).toBe("none");
  await search.focus();
  await expect.poll(outline).not.toBe("none");
  await search.fill("auto");
  await expect(said).toHaveText("1 model matches “auto”.");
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
  await expect(change.locator("..").locator("input")).toBeHidden();

  const picker = page.waitForEvent("filechooser");
  await change.press("Enter");
  expect((await picker).isMultiple()).toBe(false);
});

test.describe("on a phone", () => {
  test.use(PHONE);

  test("the outline of the Settings chips isn't cut off", async ({ page, signIn }) => {
    await signIn();
    await page.goto("/settings");
    const strip = page.getByRole("navigation", { name: "Settings" });
    const row = (await strip.boundingBox())!;
    const chip = (await strip.getByRole("button", { name: "Account" }).boundingBox())!;
    /* The outline is 1px, around the chip. */
    expect(chip.y - row.y).toBeGreaterThanOrEqual(1);
    expect(row.y + row.height - (chip.y + chip.height)).toBeGreaterThanOrEqual(1);
  });

  test("a tap picks a theme and a color", async ({ page, signIn }) => {
    await signIn();
    await page.goto("/settings");
    await page.getByRole("radio", { name: "Dark" }).tap();
    await expect(picked(page, "Theme")).toHaveText("Dark");
    await page.getByRole("radio", { name: "Grape" }).tap();
    await expect(page.locator("html")).toHaveAttribute("data-accent", "grape");
  });

  test("a server goes with two taps, however long the second one takes", async ({ page, signIn }) => {
    const owner = await elsewhere(await signIn());
    await owner.mutation(api.mcpServers.addServer, { name: "Tracker", url: "https://tracker.e2e.invalid/mcp" });
    await page.goto("/integrations");
    await page.getByRole("button", { name: /^Advanced/ }).tap();
    await page.getByRole("button", { name: "Remove Tracker" }).tap();
    await page.waitForTimeout(4_000);
    await page.getByRole("button", { name: "Remove?" }).tap();
    await expect(page.getByText("No servers yet.")).toBeVisible();
  });
});
