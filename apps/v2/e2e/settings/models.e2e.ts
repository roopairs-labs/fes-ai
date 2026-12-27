import type { Page } from "@playwright/test";

import { expect, test } from "../support/fixtures";
import { openSection } from "./helpers";

const keyField = (page: Page) => page.getByLabel("OpenRouter API key");
const advanced = (page: Page) => page.getByRole("button", { name: /^Advanced/ });

async function expectKeyInFront(page: Page) {
  await expect(keyField(page)).toBeInViewport({ ratio: 0.9 });
  await expect(page.getByText("Get a key at openrouter.ai/keys")).toBeInViewport({ ratio: 0.9 });
  await expect(keyField(page)).toBeFocused();
}

test("Models opens with the models, and the key waits under Advanced", async ({ page, signIn }) => {
  await signIn();
  await page.goto("/settings/models");
  await expect(page.getByRole("switch", { name: "Show Auto in the model menu" })).toBeVisible();
  await expect(advanced(page)).toHaveAttribute("aria-expanded", "false");
  await expect(keyField(page)).toHaveCount(0);

  await advanced(page).click();
  await expect(keyField(page)).toBeVisible();
  await expect(keyField(page)).not.toBeFocused();

  await advanced(page).click();
  await expect(keyField(page)).toHaveCount(0);
});

test("without a key, a note leads to it, more than once", async ({ page, signIn }) => {
  await signIn();
  await page.goto("/settings/models");
  await page.getByRole("button", { name: "Add your key" }).click();
  await expectKeyInFront(page);

  await page.getByRole("heading", { level: 1 }).scrollIntoViewIfNeeded();
  await page.getByRole("button", { name: "Add your key" }).click();
  await expectKeyInFront(page);
});

test("the chat's model menu leads to the key, and Back returns to the chat", async ({ page, signIn }) => {
  await signIn();
  await page.goto("/");
  await page.getByRole("button", { name: "Choose model" }).click();
  await page.getByRole("button", { name: "Add your key for every model" }).click();
  await expect(page).toHaveURL("/settings/models#openrouter-key");
  await expectKeyInFront(page);

  await page.goBack();
  await expect(page).toHaveURL("/");
  await expect(page.getByRole("button", { name: "Choose model" })).toBeVisible();
});

test("the key's address opens it, and leaving the page closes it again", async ({ page, signIn }) => {
  await signIn();
  await page.goto("/settings/models#openrouter-key");
  await expectKeyInFront(page);

  await openSection(page, "Account");
  await expect(advanced(page)).toHaveCount(0);
  await openSection(page, "Models");
  await expect(advanced(page)).toHaveAttribute("aria-expanded", "false");
});
