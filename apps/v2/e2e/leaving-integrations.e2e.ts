import type { Page } from "@playwright/test";

import { api } from "@whirl/backend/convex/_generated/api";

import { interceptConvex } from "./support/convex-traffic";
import { expect, test } from "./support/fixtures";

/* The browser asks before the page closes on something that would be lost, and
   only then. */

const asksBeforeLeaving = (page: Page) =>
  page.evaluate(() => {
    const leaving = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(leaving);
    return leaving.defaultPrevented;
  });

const card = (page: Page) =>
  page.locator("section").filter({ has: page.getByText("Custom MCP servers", { exact: true }) }).last();
const press = (page: Page, name: string) => card(page).getByRole("button", { name, exact: true }).click();
const none = (page: Page) => card(page).getByText("No servers yet. Add one to give FES AI your own tools.");

async function openServers(page: Page) {
  await page.goto("/integrations");
  await page.getByRole("button", { name: /^Advanced/ }).click();
  await expect(card(page)).toBeVisible();
}

async function fillIn(page: Page) {
  await press(page, "Add server");
  await card(page).getByLabel("Name").fill("Shop Directory");
  await card(page).getByLabel("Server URL").fill("https://fes.directory/mcp");
}

async function remove(page: Page) {
  await press(page, "Remove Shop Directory");
  await press(page, "Remove?");
}

test("after a server is removed, leaving doesn't ask while the list of apps is still refreshing", async ({ page, signIn }) => {
  const convex = await interceptConvex(page);
  convex.hold(api.connectors.sync.refreshIfStale);
  await signIn();
  await openServers(page);
  await fillIn(page);
  await press(page, "Add server");
  await expect(card(page).getByText(/^fes\.directory · /)).toBeVisible();
  await remove(page);
  await expect(none(page)).toBeVisible();
  await expect.poll(() => convex.isHeld(api.connectors.sync.refreshIfStale)).toBe(true);
  expect(await asksBeforeLeaving(page)).toBe(false);
});

test("nor while a saved server is still being tested again", async ({ page, signIn }) => {
  const convex = await interceptConvex(page);
  await signIn();
  await openServers(page);
  await fillIn(page);
  await press(page, "Test connection");
  await expect(card(page).getByRole("status")).toHaveText(/^Connected · /);
  convex.hold(api.mcpServers.testConnection);
  await press(page, "Add server");
  await expect.poll(() => convex.isHeld(api.mcpServers.testConnection)).toBe(true);
  await remove(page);
  await expect(none(page)).toBeVisible();
  expect(await asksBeforeLeaving(page)).toBe(false);
});

test("leaving still asks while a change hasn't been saved", async ({ page, signIn }) => {
  const convex = await interceptConvex(page);
  await signIn();
  await openServers(page);
  await fillIn(page);
  await press(page, "Add server");
  await expect(card(page).getByText(/^fes\.directory · /)).toBeVisible();
  convex.hold(api.mcpServers.removeServer);
  await remove(page);
  await expect.poll(() => convex.isHeld(api.mcpServers.removeServer)).toBe(true);
  expect(await asksBeforeLeaving(page)).toBe(true);
  convex.release(api.mcpServers.removeServer);
  await expect(none(page)).toBeVisible();
  await expect.poll(() => asksBeforeLeaving(page)).toBe(false);
});
