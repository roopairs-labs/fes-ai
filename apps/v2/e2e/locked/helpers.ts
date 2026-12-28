import type { Page } from "@playwright/test";

import { expect } from "../support/fixtures";

export const PASSWORD = "a long walk-in cooler";

/** Types /lock in the message box and goes through the four steps. */
export async function lockChat(page: Page) {
  await page.getByPlaceholder("Ask anything").fill("/lock");
  await page.getByRole("menuitem", { name: "Lock this chat" }).click();
  const dialog = page.getByRole("dialog", { name: "Lock this chat" });
  await dialog.getByRole("button", { name: "Set a password" }).click();
  await dialog.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await dialog.getByLabel("Confirm password").fill(PASSWORD);
  await dialog.getByRole("button", { name: "Lock this chat" }).click();
  await dialog.getByRole("button", { name: "Download" }).click();
  await dialog.getByRole("button", { name: "I saved it" }).click();
  await dialog.getByRole("button", { name: "Continue" }).click();
  await expect(dialog).toHaveCount(0);
}

/** Sends in a locked chat. It keeps the text while the chat is still opening. */
export async function sendLocked(page: Page, text: string) {
  const box = page.getByPlaceholder("Ask anything (locked chat)");
  await box.fill(text);
  await expect(async () => {
    await page.getByRole("button", { name: "Send message" }).click({ timeout: 1_000 });
    await expect(box).toHaveValue("", { timeout: 1_000 });
  }).toPass();
}

/** Picks something in the ⋯ menu of a chat in the sidebar. */
export async function pickInChatMenu(page: Page, title: string, item: string) {
  await page.getByRole("button", { name: `Actions for ${title}`, exact: true }).click();
  await page.getByRole("menuitem", { name: item, exact: true }).click();
}
