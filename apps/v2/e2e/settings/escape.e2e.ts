import type { Page } from "@playwright/test";

import { expect, test } from "../support/fixtures";

const title = (page: Page, name: string) => page.getByRole("heading", { level: 1, name });

test("Escape closes Settings", async ({ page, signIn }) => {
  await signIn();
  await page.goto("/settings");
  await expect(title(page, "Preferences")).toBeVisible();
  /* Search stays on the page while it's closed, and used to keep the key. */
  await expect(page.getByRole("dialog", { name: "Search chats", includeHidden: true })).toBeAttached();

  await page.keyboard.press("Escape");
  await expect(page).toHaveURL("/");
});

test("Escape first leaves the box you're typing in, which saves it", async ({ page, signIn }) => {
  await signIn();
  await page.goto("/settings");
  const box = page.getByLabel("Instructions for FES AI");
  await box.click();
  await page.keyboard.type("Call me first.");

  await page.keyboard.press("Escape");
  await expect(box).not.toBeFocused();
  await expect(page.getByText("Saved.", { exact: true })).toBeVisible();
  await expect(page).toHaveURL("/settings");

  await page.keyboard.press("Escape");
  await expect(page).toHaveURL("/");
});

test("Escape doesn't close Settings over a half-written skill", async ({ page, signIn }) => {
  await signIn();
  await page.goto("/settings/skills");
  await page.getByRole("button", { name: "New skill" }).click();
  const instructions = page.getByPlaceholder(/When I ask for a weekly report/);
  await instructions.fill("Write it in three lines.");

  await page.keyboard.press("Escape");
  await expect(instructions).not.toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL("/settings/skills");
  await expect(instructions).toHaveValue("Write it in three lines.");

  await page.getByRole("button", { name: "Cancel" }).click();
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL("/");
});

test("Escape doesn't close Settings over a half-typed invite", async ({ page, signIn }) => {
  await signIn();
  await page.goto("/settings/members");
  const email = page.getByRole("form", { name: "Invite someone" }).getByLabel("Email");
  await email.fill("dee@");

  await page.keyboard.press("Escape");
  await expect(email).not.toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL("/settings/members");
  await expect(email).toHaveValue("dee@");

  await email.clear();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL("/");
});

test("Escape first clears the search for a model, then leaves it", async ({ page, signIn }) => {
  await signIn();
  await page.goto("/settings/models");
  const search = page.getByPlaceholder("Search models…");
  await search.fill("auto");

  await page.keyboard.press("Escape");
  await expect(search).toHaveValue("");
  await expect(search).toBeFocused();

  await page.keyboard.press("Escape");
  await expect(search).not.toBeFocused();
  await expect(page).toHaveURL("/settings/models");

  await page.keyboard.press("Escape");
  await expect(page).toHaveURL("/");
});

test("Escape closes an open menu or search, and Settings stays", async ({ page, signIn }) => {
  await signIn();
  await page.goto("/settings/models");
  for (const name of [/filter/i, /Sam Rivera/]) {
    await page.getByRole("button", { name }).click();
    await expect(page.getByRole("menu")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(title(page, "Models")).toBeVisible();
  }

  await page.keyboard.press("ControlOrMeta+k");
  await expect(page.getByRole("dialog", { name: "Search chats" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Search chats" })).toBeHidden();
  await expect(page).toHaveURL("/settings/models");
});
