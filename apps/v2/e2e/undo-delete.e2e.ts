import type { Page } from "@playwright/test";
import { api } from "@whirl/backend/convex/_generated/api";

import { interceptConvex } from "./support/convex-traffic";
import { expect, test as base } from "./support/fixtures";
import { baseURL } from "./support/server";

/* Undo keeps a chat, whatever another tab still has on its way. */

const NAME = "Cold fryer";
const ANSWER = "Check the pilot light.";
const UNDO_WINDOW_MS = 20_000;

const chat = (page: Page) => page.getByRole("button", { name: NAME, exact: true });
const undo = (page: Page) => page.getByRole("button", { name: "Undo" });

async function deleteChat(page: Page) {
  await page.getByRole("button", { name: `Actions for ${NAME}` }).press("Enter");
  await page.getByRole("menuitem", { name: "Delete" }).press("Enter");
  await expect(undo(page)).toBeVisible();
  await expect(chat(page)).toHaveCount(0);
}

type Tab = { page: Page; traffic: Awaited<ReturnType<typeof interceptConvex>> };

type Tabs = {
  other: Tab;
  /** The other tab first, so Undo is about the later one. */
  deleteInBoth: () => Promise<void>;
  /** In the first tab. */
  bringBack: () => Promise<void>;
};

const test = base.extend<{ tabs: Tabs }>({
  /** The same chat in the list of two tabs. The other tab's clock moves when
   *  the test says, so it has a browser of its own: tabs share a clock. */
  tabs: async ({ browser, page, setReply, signIn }, provide) => {
    const traffic = await interceptConvex(page);
    await setReply({ to: NAME, title: NAME, steps: [{ text: ANSWER }] });
    await signIn();
    await page.goto("/");
    await page.getByPlaceholder("Ask anything").fill(NAME);
    await page.getByPlaceholder("Ask anything").press("Enter");
    await expect(page.getByText(ANSWER)).toBeVisible();
    await expect(chat(page)).toBeVisible();

    const elsewhere = await browser.newContext({ baseURL, storageState: await page.context().storageState() });
    const otherPage = await elsewhere.newPage();
    const other = { page: otherPage, traffic: await interceptConvex(otherPage) };
    await otherPage.goto("/");
    await expect(chat(otherPage)).toBeVisible();
    await otherPage.clock.install();

    await provide({
      other,
      deleteInBoth: async () => {
        /* A deleted chat leaves the other tab's list once the server knows. */
        traffic.hold(api.threadDeletion.start);
        await deleteChat(page);
        await deleteChat(other.page);
        await expect.poll(() => other.traffic.isAnswered(api.threadDeletion.start)).toBe(true);
        traffic.release(api.threadDeletion.start);
        await expect.poll(() => traffic.isAnswered(api.threadDeletion.start)).toBe(true);
      },
      bringBack: async () => {
        await undo(page).click();
        await expect(chat(page)).toBeVisible();
        await expect.poll(() => traffic.isAnswered(api.threadDeletion.undo)).toBe(true);
      },
    });
    await elsewhere.close();
  },
});

test.afterEach(async ({ page }) => {
  await page.reload();
  await chat(page).click();
  await expect(page.getByText(ANSWER)).toBeVisible();
});

test("Undo also ends the delete another tab is still counting down", async ({ tabs: { other, deleteInBoth, bringBack } }) => {
  await deleteInBoth();
  await bringBack();

  await other.page.clock.runFor(UNDO_WINDOW_MS);
  await expect.poll(() => other.traffic.isAnswered(api.threads.deleteThread)).toBe(true);
  await expect(chat(other.page)).toBeVisible();
});

test("Undo at the last moment holds when the other tab's delete is already on its way", async ({ tabs: { other, deleteInBoth, bringBack } }) => {
  await deleteInBoth();
  other.traffic.hold(api.threads.deleteThread);
  await other.page.clock.runFor(UNDO_WINDOW_MS);
  await expect.poll(() => other.traffic.isHeld(api.threads.deleteThread)).toBe(true);
  await bringBack();

  other.traffic.release(api.threads.deleteThread);
  await expect.poll(() => other.traffic.isAnswered(api.threads.deleteThread)).toBe(true);
  await expect(chat(other.page)).toBeVisible();
});

test("a delete from before Undo that gets there late says the chat was brought back", async ({ page, tabs: { other, bringBack } }) => {
  other.traffic.hold(api.threadDeletion.start);
  await deleteChat(other.page);
  await deleteChat(page);
  await bringBack();

  other.traffic.release(api.threadDeletion.start);
  await expect(other.page.getByText(`"${NAME}" was brought back in another tab.`)).toBeVisible();
  await expect(chat(other.page)).toBeVisible();
  await other.page.clock.runFor(UNDO_WINDOW_MS);
  expect(other.traffic.sent(api.threads.deleteThread)).toEqual([]);
});
