import { expect, test } from "../support/fixtures";
import { TRACKER_URL } from "../support/tracker";

test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

test("a long app name in the + menu ends in dots, inside the screen", async ({ page, signIn }) => {
  const name = "Fremont and Oakland work orders, parts and invoices";
  await signIn();
  await page.goto("/integrations");
  await page.getByRole("button", { name: /^Advanced/ }).tap();
  const servers = page.locator("section").filter({ has: page.getByText("Custom MCP servers", { exact: true }) }).last();
  await servers.getByRole("button", { name: "Add server", exact: true }).tap();
  await servers.getByLabel("Name").fill(name);
  await servers.getByLabel("Server URL").fill(`${TRACKER_URL}/mcp`);
  await servers.getByRole("button", { name: "Add server", exact: true }).tap();
  await expect(servers.getByRole("button", { name: `Edit ${name}` })).toBeVisible();

  await page.getByRole("navigation").getByText("Chat", { exact: true }).tap();
  await page.getByRole("button", { name: "mention an integration" }).tap();
  await page.getByRole("menuitem", { name: "Integrations" }).tap();
  const app = page.getByRole("menuitem", { name });
  await expect(app).toBeInViewport({ ratio: 1 });
  const isCut = await app.getByText(name).evaluate((label) => label.scrollWidth > label.clientWidth);
  expect(isCut).toBe(true);

  await app.tap();
  await expect(page.getByPlaceholder("Ask anything")).toHaveValue(`@${name} `);
});
