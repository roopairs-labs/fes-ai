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
  await expect(search).toBeVisible();
  await page.keyboard.type("fryer");
  await expect(search.getByRole("textbox")).toHaveValue("fryer");
  await page.keyboard.press("Escape");
  await expect(search).toBeHidden();

  await expect(messageBox(page)).toHaveValue("");
});

test("the first letters after Ctrl+K go in the search box", async ({ page, signIn }) => {
  await signIn();
  await page.goto("/");
  await expect(messageBox(page)).toBeFocused();

  const search = page.getByRole("dialog", { name: "Search chats" });
  for (const word of ["fryer", "oven", "freezer"]) {
    await page.keyboard.press("ControlOrMeta+k");
    await page.keyboard.type(word);
    await expect(search.getByRole("textbox")).toHaveValue(word);
    await page.keyboard.press("Escape");
    await expect(search).toBeHidden();
    await expect(messageBox(page)).toBeFocused();
  }
  await expect(messageBox(page)).toHaveValue("");
});

test("typing goes in the search box after a click beside it", async ({ page, signIn }) => {
  await signIn();
  await page.goto("/");
  await page.keyboard.press("ControlOrMeta+k");
  const search = page.getByRole("dialog", { name: "Search chats" });
  await search.getByText("No chats yet.").click();
  await expect(search.getByRole("textbox")).not.toBeFocused();

  await page.keyboard.type("oven");
  await expect(search.getByRole("textbox")).toHaveValue("oven");
  await expect(messageBox(page)).toHaveValue("");
});

test("typing goes in the message box while a tooltip shows", async ({ page, setReply, signIn }) => {
  const question = "How often should I change fryer oil?";
  await setReply({ to: question, steps: [{ text: "Every five to seven days." }] });
  await signIn();
  await page.goto("/");
  await messageBox(page).fill(question);
  await messageBox(page).press("Enter");
  await page.getByText("Every five to seven days.").click();
  await expect(messageBox(page)).not.toBeFocused();

  await page.getByRole("button", { name: "Copy message" }).last().hover();
  await expect(page.locator("[data-slot='tooltip-content']")).toHaveText("Copy message");
  await page.keyboard.type("And the filter?");
  await expect(messageBox(page)).toHaveValue("And the filter?");
});
