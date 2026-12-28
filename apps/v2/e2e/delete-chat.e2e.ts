import type { Page } from "@playwright/test";
import { api } from "@whirl/backend/convex/_generated/api";

import { interceptConvex } from "./support/convex-traffic";
import { expect, test } from "./support/fixtures";

/* "Deleted" is true from the moment it shows, whatever happens to the tab. */

const NAME = "Cold fryer";
/* What this browser keeps of a chat, to show it at once next time. */
const savedCopies = (page: Page) =>
  page.evaluate((name) => Object.values({ ...localStorage }).filter((saved) => saved.includes(name)).length, NAME);
const chat = (page: Page) => page.getByRole("button", { name: NAME, exact: true });
/* The chat list has loaded once the other chat in it shows. */
const listLoaded = (page: Page) => expect(page.getByRole("button", { name: "Warm oven", exact: true })).toBeVisible();

async function ask(page: Page, title: string) {
  await page.goto("/");
  await page.getByPlaceholder("Ask anything").fill(title);
  await page.getByPlaceholder("Ask anything").press("Enter");
  await expect(page.getByRole("button", { name: title, exact: true })).toBeVisible();
}

let address = "";
const words = (page: Page) => page.getByText("Check the pilot light.");
const messageBox = (page: Page) => page.getByPlaceholder("Ask anything");

async function deleteChat(page: Page) {
  await page.getByRole("button", { name: `Actions for ${NAME}` }).press("Enter");
  await page.getByRole("menuitem", { name: "Delete" }).press("Enter");
  await expect(page.getByText(`Deleted "${NAME}"`)).toBeVisible();
  await expect(chat(page)).toHaveCount(0);
}

test.beforeEach(async ({ page, setReply, signIn }) => {
  for (const title of [NAME, "Warm oven"]) await setReply({ to: title, title, steps: [{ text: "Check the pilot light." }] });
  await signIn();
  await ask(page, NAME);
  await expect.poll(() => savedCopies(page)).toBeGreaterThan(0);
  address = page.url();
  await ask(page, "Warm oven");
});

test("a deleted chat doesn't come back when the page is loaded again, and no copy stays here", async ({ page }) => {
  await deleteChat(page);
  await expect.poll(() => savedCopies(page)).toBe(0);
  await page.reload();
  await listLoaded(page);
  await expect(chat(page)).toHaveCount(0);

  await page.goto(address);
  await expect(page.getByText("Chat not found")).toBeVisible();
  await expect(words(page)).toHaveCount(0);
  await expect(messageBox(page)).toHaveCount(0);
});

test("a deleted chat is gone from other tabs too, and Undo brings it back to them", async ({ context, page }) => {
  await deleteChat(page);
  const other = await context.newPage();
  await other.goto("/");
  await listLoaded(other);
  await expect(chat(other)).toHaveCount(0);

  await page.getByRole("button", { name: "Undo" }).click();
  await expect(chat(page)).toBeVisible();
  await expect(chat(other)).toBeVisible();
});

test("a tab that has the chat open lets go of it, and has it again after Undo", async ({ context, page }) => {
  const other = await context.newPage();
  await other.goto(address);
  await expect(words(other)).toBeVisible();
  await messageBox(other).fill("And the thermostat?");

  await deleteChat(page);
  await expect(other.getByText("Chat not found")).toBeVisible();
  await expect(messageBox(other)).toHaveCount(0);

  await page.getByRole("button", { name: "Undo" }).click();
  await expect(words(other)).toBeVisible();
  await expect(messageBox(other)).toHaveValue("And the thermostat?");
});

test("it says Deleted only once the server has it, however slow the connection", async ({ context }) => {
  const slow = await context.newPage();
  const traffic = await interceptConvex(slow);
  await slow.goto("/");
  await listLoaded(slow);
  traffic.hold(api.threadDeletion.start);
  await slow.getByRole("button", { name: `Actions for ${NAME}` }).press("Enter");
  await slow.getByRole("menuitem", { name: "Delete" }).press("Enter");
  await expect(slow.getByText(`Deleting "${NAME}"…`)).toBeVisible();
  await expect(chat(slow)).toHaveCount(0);
  await expect(slow.getByText(`Deleted "${NAME}"`)).toHaveCount(0);

  traffic.release(api.threadDeletion.start);
  await expect(slow.getByText(`Deleted "${NAME}"`)).toBeVisible();
  await expect(slow.getByText("Deleting")).toHaveCount(0);
  await expect(slow.getByRole("button", { name: "Undo" })).toHaveCount(1);
  await slow.close();

  const later = await context.newPage();
  await later.goto(address);
  await expect(later.getByText("Chat not found")).toBeVisible();
});
