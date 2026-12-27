import type { Page } from "@playwright/test";

import { expect, test } from "../support/fixtures";

async function ask(page: Page, question: string, answer: string) {
  await page.goto("/");
  await page.getByPlaceholder("Ask anything").fill(question);
  await page.getByPlaceholder("Ask anything").press("Enter");
  await expect(page.getByText(answer)).toBeVisible();
}

test("a chat can be shared with the keyboard, and the shared page is headed by its name", async ({
  browserName,
  page,
  setReply,
  signIn,
}) => {
  const question = `Which gasket fits our walk-in cooler? Asked in ${browserName}.`;
  const answer = "Check the model on its rating plate.";
  await setReply({ to: question, title: "Cooler gasket", steps: [{ text: answer }] });
  await signIn();
  await ask(page, question, answer);

  await page.getByRole("button", { name: "Share this conversation" }).press("Enter");
  const menu = page.getByRole("dialog", { name: "Share this conversation" });
  await expect(menu.getByRole("status")).toBeEmpty();
  await menu.getByRole("button", { name: "Create link" }).press("Enter");
  await expect(menu.getByRole("button", { name: "Copy share link" })).toBeFocused();
  await expect(menu.getByRole("status")).toHaveText("Link created");

  const link = await menu.getByRole("button", { name: "Open", exact: true }).getAttribute("href");
  await page.goto(link!);
  await expect(page.getByRole("heading", { level: 1, name: "Cooler gasket" })).toBeVisible();
});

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
