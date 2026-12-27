import type { Page } from "@playwright/test";

import { expect, test } from "../support/fixtures";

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

  await press(page, "Add header");
  await expect(card(page).getByLabel("Header 1 name")).toBeFocused();
  await expect(card(page).getByLabel("Header 1 value")).toBeVisible();
  await press(page, "Remove header 1");
  await expect(button(page, "Add header")).toBeFocused();
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("opening a form doesn't bring up the keyboard", async ({ page, signIn }) => {
    await signIn();
    await openServers(page);
    await button(page, "Add server").tap();
    await expect(card(page).getByRole("group", { name: "Add server" })).toBeFocused();
  });
});
