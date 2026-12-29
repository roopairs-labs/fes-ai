import type { Page } from "@playwright/test";

import { expect } from "./fixtures";
import { TRACKER_KEY, TRACKER_URL } from "./tracker";

/** Connects Tracker the way a person does, by its address and a key. Replies to
 *  an approved call are found by the app's name, so a test gives it its own. */
export async function addTracker(page: Page, name: string, path = "/mcp") {
  await page.goto("/integrations");
  await page.getByRole("button", { name: /^Advanced/ }).click();
  const servers = page.locator("section").filter({ has: page.getByText("Custom MCP servers", { exact: true }) }).last();
  await servers.getByRole("button", { name: "Add server", exact: true }).click();
  await servers.getByLabel("Name").fill(name);
  await servers.getByLabel("Server URL").fill(`${TRACKER_URL}${path}`);
  await servers.getByRole("button", { name: "Add header", exact: true }).click();
  await servers.getByPlaceholder("Authorization", { exact: true }).fill("Authorization");
  await servers.getByPlaceholder("Bearer …").fill(`Bearer ${TRACKER_KEY}`);
  await servers.getByRole("button", { name: "Add server", exact: true }).click();
  await expect(servers.getByRole("button", { name: `Edit ${name}` })).toBeVisible();
}
