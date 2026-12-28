import type { Locator, Page } from "@playwright/test";
import { api } from "@whirl/backend/convex/_generated/api";

import { actAs } from "../orders/team";
import { expect, test } from "../support/fixtures";
import { TRACKER_KEY, TRACKER_URL } from "../support/tracker";

/* Integrations > Advanced > Custom MCP servers, without a mouse. A form and a
   row take the focus with them when they go, and a button that is still there
   has to pick it up. */

const card = (page: Page) =>
  page.locator("section").filter({ has: page.getByText("Custom MCP servers", { exact: true }) }).last();
const button = (page: Page, name: string) => card(page).getByRole("button", { name, exact: true });
const press = (page: Page, name: string) => button(page, name).press("Enter");
const box = (page: Page, name: string) => card(page).getByRole("textbox", { name });

async function openServers(page: Page) {
  await page.goto("/integrations");
  await page.getByRole("button", { name: /^Advanced/ }).press("Enter");
  await expect(card(page)).toBeVisible();
}

async function add(page: Page, name: string) {
  await press(page, "Add server");
  await expect(box(page, "Name")).toBeFocused();
  await page.keyboard.type(name);
  await box(page, "Server URL").fill(`https://${name.toLowerCase()}.e2e.invalid/mcp`);
  await press(page, "Add server");
  await expect(button(page, `Edit ${name}`)).toBeFocused();
}

test("the focus stays with the servers while they are added, edited and removed", async ({ page, signIn }) => {
  await signIn();
  await openServers(page);
  await add(page, "Boilers");
  await add(page, "Tracker");

  for (const leave of ["Cancel", "Save"]) {
    await press(page, "Edit Boilers");
    await expect(box(page, "Name")).toBeFocused();
    await press(page, leave);
    await expect(button(page, "Edit Boilers")).toBeFocused();
  }
  await press(page, "Add server");
  await press(page, "Cancel");
  await expect(button(page, "Add server")).toBeFocused();

  await press(page, "Remove Boilers");
  await press(page, "Remove?");
  await expect(button(page, "Edit Tracker")).toBeFocused();
  await press(page, "Remove Tracker");
  await press(page, "Remove?");
  await expect(button(page, "Add server")).toBeFocused();
});

test("a form says what it's still missing, and each header's boxes have names", async ({ page, signIn }) => {
  await signIn();
  await openServers(page);
  await press(page, "Add server");
  await press(page, "Add server");
  await expect(box(page, "Name")).toBeFocused();
  await expect(box(page, "Name")).toHaveAccessibleName(/Give the server a name\./);
  await expect(box(page, "Server URL")).toHaveAccessibleName(/Enter a full https:\/\/ URL for the server\./);
  await page.keyboard.type("Tracker");
  await expect(box(page, "Name")).toHaveAccessibleName("Name");
  await press(page, "Test connection");
  await expect(box(page, "Server URL")).toBeFocused();

  await press(page, "Add header");
  await expect(card(page).getByLabel("Header 1 name")).toBeFocused();
  await expect(card(page).getByLabel("Header 1 value")).toBeVisible();
  await press(page, "Remove header 1");
  await expect(button(page, "Add header")).toBeFocused();
});

/** How much a text stands out from the page, as WCAG counts it. */
const contrast = (text: Locator) =>
  text.evaluate((element) => {
    const canvas = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
    const luminance = (color: string) => {
      canvas.fillStyle = color;
      canvas.fillRect(0, 0, 1, 1);
      const [r, g, b] = [...canvas.getImageData(0, 0, 1, 1).data].map((channel) => {
        const c = channel / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const pair = [
      luminance(getComputedStyle(document.body).getPropertyValue("--surface")),
      luminance(getComputedStyle(element).color),
    ];
    return (Math.max(...pair) + 0.05) / (Math.min(...pair) + 0.05);
  });

for (const colorScheme of ["light", "dark"] as const) {
  test.describe(colorScheme, () => {
    test.use({ colorScheme });

    test("how a server is doing is easy to read", async ({ page, signIn }) => {
      const owner = await actAs(await signIn());
      const headers = [{ key: "Authorization", value: `Bearer ${TRACKER_KEY}` }];
      const url = `${TRACKER_URL}/mcp`;
      const id = await owner.mutation(api.mcpServers.addServer, { name: "Tracker", url, headers });
      await owner.action(api.mcpServers.testConnection, { id, url, headers });
      await owner.mutation(api.mcpServers.addServer, { name: "Boilers", url, authMode: "oauth" });
      await openServers(page);
      for (const words of [/^Connected just now$/, /^Not connected yet$/, /^tracker\.e2e\.invalid · /]) {
        const status = card(page).getByText(words).first();
        await expect(status).toBeVisible();
        expect(await contrast(status)).toBeGreaterThanOrEqual(4.5);
      }
    });
  });
}

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("opening a form doesn't bring up the keyboard", async ({ page, signIn }) => {
    await signIn();
    await openServers(page);
    await button(page, "Add server").tap();
    await expect(card(page).getByRole("group", { name: "Add server" })).toBeFocused();
  });
});
