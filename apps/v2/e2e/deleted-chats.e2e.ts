import type { Page } from "@playwright/test";

import { expect, test } from "./support/fixtures";

const DELETED = "Warm walk-in cooler";
const KEPT = "Noisy ice machine";

const chat = (page: Page, title: string) => page.getByRole("button", { name: title, exact: true });

for (const { how, leave } of [
  {
    how: "the page reloads",
    leave: async (page: Page) => {
      await page.reload();
      return page;
    },
  },
  {
    how: "the tab closes",
    leave: async (page: Page) => {
      const browser = page.context();
      await Promise.all([page.waitForEvent("close"), page.close({ runBeforeUnload: true })]);
      const next = await browser.newPage();
      await next.goto("/");
      return next;
    },
  },
]) {
  test(`a chat stays deleted when ${how} before Undo has run out`, async ({ page, setReply, signIn }) => {
    await signIn();
    await page.goto("/");
    for (const title of [KEPT, DELETED]) {
      await setReply({ to: title, title, steps: [{ text: "Check the coil first." }] });
      await page.getByRole("button", { name: "New", exact: true }).click();
      await page.getByPlaceholder("Ask anything").fill(title);
      await page.getByRole("button", { name: "Send message" }).click();
      await expect(chat(page, title)).toBeVisible();
    }
    const questions: string[] = [];
    page.on("dialog", (dialog) => {
      questions.push(dialog.type());
      return dialog.accept();
    });

    await page.getByRole("button", { name: `Actions for ${DELETED}` }).press("Enter");
    await page.getByRole("menuitem", { name: "Delete" }).press("Enter");
    await expect(page.getByRole("button", { name: "Undo" })).toBeVisible();
    const next = await leave(page);

    await expect(chat(next, KEPT)).toBeVisible();
    await expect(chat(next, DELETED)).toBeHidden();
    /* Also on the server, and not just out of sight while it's on its way. */
    await next.waitForFunction(() => Object.keys(localStorage).every((key) => !key.startsWith("unsent-deletes")));
    await next.reload();
    await expect(chat(next, KEPT)).toBeVisible();
    await expect(chat(next, DELETED)).toBeHidden();
    expect(questions).toEqual([]);
  });
}
