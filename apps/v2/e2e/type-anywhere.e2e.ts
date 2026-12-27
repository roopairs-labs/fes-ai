import type { Page } from "@playwright/test";

import { expect, test } from "./support/fixtures";

const messageBox = (page: Page) => page.getByPlaceholder("Ask anything");

test("typing right after New goes in the message box", async ({ page, signIn }) => {
  await signIn();
  await page.goto("/requests");
  await page.getByRole("button", { name: "New", exact: true }).click();
  await expect(messageBox(page)).toBeVisible();
  await expect(messageBox(page)).not.toBeFocused();

  await page.keyboard.type("Who fixes fryers?");
  await expect(messageBox(page)).toHaveValue("Who fixes fryers?");
});

test("typing after a click on an empty part of the page goes in the message box", async ({ page, signIn }) => {
  await signIn();
  await page.goto("/");
  await expect(messageBox(page)).toBeFocused();
  await page.getByRole("main").click({ position: { x: 100, y: 200 } });
  await expect(messageBox(page)).not.toBeFocused();

  await page.keyboard.type("Who fixes fryers?");
  await expect(messageBox(page)).toHaveValue("Who fixes fryers?");
});

test("an open menu or search keeps what you type", async ({ page, signIn }) => {
  await signIn();
  await page.goto("/");
  await expect(messageBox(page)).toBeVisible();

  await page.getByRole("button", { name: /Sam Rivera/ }).click();
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.type("x");
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);

  const search = page.getByRole("dialog", { name: "Search chats" });
  await page.keyboard.press("ControlOrMeta+k");
  await expect(search.getByRole("textbox")).toBeFocused();
  await page.keyboard.type("fryer");
  await expect(search.getByRole("textbox")).toHaveValue("fryer");
  await page.keyboard.press("Escape");
  await expect(search).toBeHidden();

  await expect(messageBox(page)).toHaveValue("");
});
