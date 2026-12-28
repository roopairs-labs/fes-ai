import type { Page } from "@playwright/test";

import { expect, test } from "../support/fixtures";

const SIZES = {
  desktop: { viewport: { width: 1280, height: 800 } },
  phone: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
};

async function ask(page: Page, question: string, answer: string) {
  await page.goto("/");
  await page.getByPlaceholder("Ask anything").fill(question);
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByText(answer)).toBeVisible();
}

test("a link stopped in another tab is gone from the tab that made it", async ({
  browserName,
  context,
  page,
  setReply,
  signIn,
}) => {
  const question = `How do we descale the steamer? Asked in ${browserName}.`;
  const answer = "Turn it off and let it cool.";
  await setReply({ to: question, steps: [{ text: answer }] });
  await signIn();
  await ask(page, question, answer);
  await page.getByRole("button", { name: "Share this conversation" }).click();
  await page.getByRole("button", { name: "Create link" }).click();
  await expect(page.getByRole("button", { name: "Copy share link" })).toBeVisible();

  const otherTab = await context.newPage();
  await otherTab.goto(page.url());
  await otherTab.getByRole("button", { name: "Manage the share link" }).click();
  await otherTab.getByRole("button", { name: "Stop sharing" }).click();
  await otherTab.getByRole("dialog", { name: "Stop sharing" }).getByRole("button", { name: "Stop sharing" }).click();

  await expect(page.getByRole("button", { name: "Create link" })).toBeVisible();
});

for (const [size, device] of Object.entries(SIZES)) {
  test.describe(size, () => {
    test.use(device);

    test("after Create link, the keyboard is on the new link and a screen reader hears about it", async ({
      browserName,
      page,
      setReply,
      signIn,
    }) => {
      const question = `Which gasket fits our walk-in cooler? Asked in ${browserName} on a ${size}.`;
      const answer = "Check the model on its rating plate.";
      await setReply({ to: question, steps: [{ text: answer }] });
      await signIn();
      await ask(page, question, answer);
      /* The reply is finished once it can be retried. Before that it moves. */
      await expect(page.getByRole("button", { name: "Retry message" })).toBeAttached();

      await page.getByRole("button", { name: "Share this conversation" }).press("Enter");
      const menu = page.getByRole("dialog");
      /* A screen reader only reads what is added to a status it already knows. */
      await expect(menu.getByRole("status")).toBeEmpty();
      const where = () => page.getByText(answer).boundingBox();
      /* A box is now and then empty for an instant. */
      let place: Awaited<ReturnType<typeof where>> = null;
      await expect.poll(async () => (place = await where())).not.toBeNull();
      await menu.getByRole("button", { name: "Create link" }).press("Enter");
      await expect(menu.getByRole("button", { name: "Copy share link" })).toBeFocused();
      await expect(menu.getByRole("status")).toHaveText("Link created");
      await expect.poll(where).toEqual(place);

      await page.keyboard.press("Escape");
      await expect(menu).toHaveCount(0);
      const manage = page.getByRole("button", { name: "Manage the share link" });
      await expect(manage).toBeFocused();
      await manage.press("Enter");
      await expect(menu.getByRole("button", { name: "Stop sharing" })).toBeVisible();
      await expect(menu.getByRole("status")).toBeEmpty();
    });
  });
}
