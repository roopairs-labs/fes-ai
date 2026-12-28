import type { Page } from "@playwright/test";
import { api } from "@whirl/backend/convex/_generated/api";

import { actAs } from "./orders/team";
import { expect, test } from "./support/fixtures";
import { signInPage, TRACKER_URL } from "./support/tracker";

/* "Connected" on Integrations counts and lists what is connected, not
   everything somebody once started to connect. */

const filter = (page: Page, name: RegExp) =>
  page.getByRole("group", { name: "Filter integrations" }).getByRole("button", { name });
const servers = (page: Page) =>
  page.locator("section").filter({ has: page.getByText("Custom MCP servers", { exact: true }) }).last();

test("a server or an app nobody signed in to isn't counted as connected", async ({ page, signIn }) => {
  const owner = await actAs(await signIn());
  await owner.mutation(api.mcpServers.addServer, { name: "Shop Directory", url: "https://fes.directory/mcp" });
  await owner.mutation(api.mcpServers.addServer, { name: "Tracker", url: `${TRACKER_URL}/mcp`, authMode: "oauth" });
  await owner.mutation(api.mcpServers.addServer, {
    name: "MaintainX",
    url: "https://mcp.maintainx.com/mcp",
    authMode: "oauth",
  });
  await page.goto("/integrations");
  const connected = filter(page, /^Connected/);
  await expect(connected).toHaveText(/^Connected\s*1$/);

  await connected.click();
  await expect(servers(page).getByText("Shop Directory")).toBeVisible();
  await expect(servers(page).getByText("Tracker", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Not finished" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Finish connecting MaintainX" })).toHaveCount(1);

  await filter(page, /^All/).click();
  await page.getByRole("button", { name: /^Advanced/ }).click();
  await expect(servers(page).getByText("Tracker", { exact: true })).toBeVisible();
});

test("with only an unfinished server, it says nothing is connected", async ({ page, signIn }) => {
  const owner = await actAs(await signIn());
  await owner.mutation(api.mcpServers.addServer, { name: "Tracker", url: `${TRACKER_URL}/mcp`, authMode: "oauth" });
  await page.goto("/integrations");
  await page.getByRole("button", { name: /^Advanced/ }).click();
  await expect(servers(page).getByText("Tracker", { exact: true })).toBeVisible();
  const connected = filter(page, /^Connected/);
  await expect(connected).toHaveText("Connected");
  await connected.click();
  await expect(page.getByText("Nothing connected yet")).toBeVisible();
  await expect(page.getByText("Tracker", { exact: true })).toHaveCount(0);
});

test("a server added or disconnected in that view keeps its row", async ({ page, context, signIn }) => {
  const owner = await actAs(await signIn());
  await owner.mutation(api.mcpServers.addServer, { name: "Shop Directory", url: "https://fes.directory/mcp" });
  await context.route(`${TRACKER_URL}/authorize?**`, (route) =>
    route.fulfill({ contentType: "text/html", body: signInPage(route.request().url()) }),
  );
  await page.goto("/integrations");
  const connected = filter(page, /^Connected/);
  await expect(connected).toHaveText(/^Connected\s*1$/);
  await connected.click();
  const card = servers(page);
  const press = (name: string) => card.getByRole("button", { name, exact: true }).click();
  await press("Add server");
  await card.getByLabel("Name").fill("Tracker");
  await card.getByLabel("Server URL").fill(`${TRACKER_URL}/mcp`);
  await card.getByText("OAuth", { exact: true }).click();
  await press("Add server");
  await expect(card.getByText(/Not connected yet$/)).toBeVisible();
  await expect(connected).toHaveText(/^Connected\s*1$/);

  const popups = page.waitForEvent("popup");
  await press("Connect Tracker");
  const popup = await popups;
  const closed = popup.waitForEvent("close");
  await popup.getByRole("link", { name: "Allow FES AI" }).click();
  await closed;
  await expect(connected).toHaveText(/^Connected\s*2$/);

  await press("Edit Tracker");
  await press("Disconnect");
  await expect(connected).toHaveText(/^Connected\s*1$/);
  await expect(card.getByRole("button", { name: "Connect", exact: true })).toBeVisible();
  await expect(card.getByText(/was removed/)).toHaveCount(0);
  await press("Cancel");

  await filter(page, /^All/).click();
  await connected.click();
  await expect(card.getByText("Shop Directory")).toBeVisible();
  await expect(card.getByText("Tracker", { exact: true })).toHaveCount(0);
});
