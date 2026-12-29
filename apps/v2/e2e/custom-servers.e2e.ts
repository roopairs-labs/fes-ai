import type { Page } from "@playwright/test";

import { expect, test } from "./support/fixtures";
import { signInPage, TRACKER_KEY, TRACKER_URL } from "./support/tracker";

/* Integrations > Advanced: an MCP server someone adds by its address. */

const card = (page: Page) =>
  page.locator("section").filter({ has: page.getByText("Custom MCP servers", { exact: true }) }).last();
const press = (page: Page, name: string) => card(page).getByRole("button", { name, exact: true }).click();
const row = (page: Page) => card(page).getByText(/^tracker\.e2e\.invalid · /);

async function openServers(page: Page) {
  await page.goto("/integrations");
  await page.getByRole("button", { name: /^Advanced/ }).click();
  await expect(card(page)).toBeVisible();
}

async function fillIn(page: Page, url: string) {
  await press(page, "Add server");
  await card(page).getByLabel("Name").fill("Boiler Log");
  await card(page).getByLabel("Server URL").fill(url);
}

test("someone adds their own server with a key, and a chat uses it", async ({ page, signIn, setReply }, { project }) => {
  await signIn();
  await openServers(page);
  await fillIn(page, TRACKER_URL);
  await press(page, "Test connection");
  await expect(card(page).getByRole("alert")).toHaveText(/^There's no MCP server at this URL\./);

  await card(page).getByLabel("Server URL").fill(`${TRACKER_URL}/mcp`);
  await press(page, "Test connection");
  await expect(card(page).getByRole("alert")).toHaveText(/^This server needs a key or a sign-in\./);

  await press(page, "Add header");
  await card(page).getByPlaceholder("Authorization", { exact: true }).fill("Authorization");
  await card(page).getByPlaceholder("Bearer …").fill(`Bearer ${TRACKER_KEY}`);
  await press(page, "Test connection");
  await expect(card(page).getByRole("status")).toHaveText("Connected · 1 tool (find_assets)");
  await press(page, "Add server");
  await expect(row(page)).toHaveText(/Connected just now$/);

  const question = `Which boiler is due, ${project.name}?`;
  const list = { tool: "mcp_list_tools", input: { integration: "Boiler Log" } };
  const call = { tool: "mcp_call_tool", input: { integration: "Boiler Log", tool: "find_assets", arguments: "{}" } };
  await setReply({ to: question, steps: [list, call, { text: "Approve the search and I'll look." }] });
  /* What the model reads once the person approves. The search has run by then. */
  await setReply({
    to: 'Approved. FES AI runs "find_assets" on Boiler Log itself.',
    steps: [{ text: "Boiler 4, on Friday." }],
  });
  await page.goto("/");
  await page.getByPlaceholder("Ask anything").fill(question);
  await page.getByPlaceholder("Ask anything").press("Enter");
  await expect(page.getByText("Use “Find assets” in Boiler Log (tracker.e2e.invalid)")).toBeVisible();
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(page.getByText("Boiler 4, on Friday.")).toBeVisible();
  await expect(page.getByText("Approved: Use “Find assets” in Boiler Log.")).toBeVisible();
  await expect(page.getByText("You approved this. It ran.")).toBeVisible();

  await openServers(page);
  await expect(row(page)).toHaveText(/Connected /);
});

test("a server saved without a test says so, and a new address that was tested says it works", async ({ page, signIn }) => {
  await signIn();
  await openServers(page);
  await fillIn(page, "https://fes.directory/mcp/");
  await press(page, "Add server");
  const added = card(page).getByText(/^fes\.directory · /);
  /* Only an answer from the server says it's connected. */
  await expect(added).toHaveText(/Not tested yet$/);

  await press(page, "Edit Boiler Log");
  await card(page).getByLabel("Server URL").fill("https://fes.directory/mcp");
  await press(page, "Test connection");
  await expect(card(page).getByRole("status")).toHaveText(/^Connected · \d+ tools/);
  await press(page, "Save");
  await expect(added).toHaveText(/Connected just now$/);
});

test("someone signs in to their own server", async ({ page, context, signIn }) => {
  await signIn();
  await context.route(`${TRACKER_URL}/authorize?**`, (route) =>
    route.fulfill({ contentType: "text/html", body: signInPage(route.request().url()) }),
  );
  await openServers(page);
  await fillIn(page, `${TRACKER_URL}/mcp`);
  await card(page).getByText("OAuth", { exact: true }).click();
  await press(page, "Add server");
  await expect(row(page)).toHaveText(/Not connected yet$/);

  const popups = page.waitForEvent("popup");
  await press(page, "Connect Boiler Log");
  const popup = await popups;
  const closed = popup.waitForEvent("close");
  await popup.getByRole("link", { name: "Allow FES AI" }).click();
  await closed;
  await expect(row(page)).toHaveText(/Connected just now$/);

  await press(page, "Edit Boiler Log");
  await press(page, "Test connection");
  await expect(card(page).getByRole("status")).toHaveText("Connected · 1 tool (find_assets)");
});
