import type { Page } from "@playwright/test";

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

test.beforeEach(async ({ page, setReply, signIn }) => {
  for (const title of [NAME, "Warm oven"]) await setReply({ to: title, title, steps: [{ text: "Check the pilot light." }] });
  await signIn();
  await ask(page, NAME);
  await expect.poll(() => savedCopies(page)).toBeGreaterThan(0);
  await ask(page, "Warm oven");
  await page.getByRole("button", { name: `Actions for ${NAME}` }).press("Enter");
  await page.getByRole("menuitem", { name: "Delete" }).press("Enter");
  await expect(page.getByText(`Deleted "${NAME}"`)).toBeVisible();
  await expect(chat(page)).toHaveCount(0);
});

test("a deleted chat doesn't come back when the page is loaded again, and no copy stays here", async ({ page }) => {
  await expect.poll(() => savedCopies(page)).toBe(0);
  await page.reload();
  await listLoaded(page);
  await expect(chat(page)).toHaveCount(0);
});

test("a deleted chat is gone from other tabs too, and Undo brings it back to them", async ({ context, page }) => {
  const other = await context.newPage();
  await other.goto("/");
  await listLoaded(other);
  await expect(chat(other)).toHaveCount(0);

  await page.getByRole("button", { name: "Undo" }).click();
  await expect(chat(page)).toBeVisible();
  await expect(chat(other)).toBeVisible();
});
