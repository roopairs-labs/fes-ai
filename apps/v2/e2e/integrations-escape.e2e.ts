import type { Page } from "@playwright/test";
import { api } from "@whirl/backend/convex/_generated/api";

import { actAs } from "./orders/team";
import { expect, test } from "./support/fixtures";

/* Escape on Integrations works the way it does in Settings: it leaves the box
   you're typing in, then the page, unless a form holds something unsaved. */

const URL = "https://fes.directory/mcp";
const address = (page: Page) => page.getByLabel("Server URL");
const advanced = (page: Page) => page.getByRole("button", { name: /^Advanced/ });

for (const { screen, width, height } of [
  { screen: "a computer", width: 1280, height: 800 },
  { screen: "a phone", width: 390, height: 844 },
]) {
  test(`Escape keeps a half-filled server on ${screen}`, async ({ page, signIn }) => {
    await page.setViewportSize({ width, height });
    await signIn();
    await page.goto("/integrations");
    await advanced(page).click();
    await page.getByRole("button", { name: "Add server" }).click();
    await address(page).fill(URL);

    await page.keyboard.press("Escape");
    await expect(address(page)).not.toBeFocused();
    await page.keyboard.press("Escape");
    /* Long enough for the page to have gone. */
    await page.waitForTimeout(500);
    await expect(page).toHaveURL("/integrations");
    await expect(address(page)).toHaveValue(URL);

    await page.getByRole("button", { name: "Cancel" }).click();
    await page.keyboard.press("Escape");
    await expect(page).toHaveURL("/");
  });
}

test("changes to a saved server stay too, and an unchanged one doesn't hold the page", async ({ page, signIn }) => {
  const owner = await actAs(await signIn());
  await owner.mutation(api.mcpServers.addServer, {
    name: "Tracker",
    url: URL,
    headers: [{ key: "X-Key", value: "a-key" }],
  });
  await page.goto("/integrations");
  await advanced(page).click();
  await page.getByRole("button", { name: "Edit Tracker" }).click();
  await page.getByRole("button", { name: "Remove header" }).click();
  await page.keyboard.press("Escape");
  await page.waitForTimeout(500);
  await expect(page).toHaveURL("/integrations");
  await expect(page.getByRole("button", { name: "Remove header" })).toHaveCount(0);

  await page.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: "Edit Tracker" }).click();
  await address(page).click();
  await page.keyboard.press("Escape");
  await expect(address(page)).not.toBeFocused();
  await expect(page).toHaveURL("/integrations");
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL("/");
});

test("Escape first clears the search for an app, then leaves it, then the page", async ({ page, signIn }) => {
  await signIn();
  await page.goto("/integrations");
  const search = page.getByRole("searchbox", { name: "Search integrations" });
  await search.fill("limble");
  await page.keyboard.press("Escape");
  await expect(search).toHaveValue("");
  await page.keyboard.press("Escape");
  await expect(search).not.toBeFocused();
  await expect(page).toHaveURL("/integrations");
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL("/");
});
