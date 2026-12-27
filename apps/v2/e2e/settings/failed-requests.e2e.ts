import type { Page } from "@playwright/test";
import { api } from "@whirl/backend/convex/_generated/api";

import { interceptConvex } from "../support/convex-traffic";
import { expect, test } from "../support/fixtures";

const INSTRUCTIONS = api.preferences.getPreferences;
const KEY = api.modelKeys.manage.settings;

const tryAgain = (page: Page) => page.getByRole("main").getByRole("button", { name: "Try again" }).click();

test("instructions that can't load leave the rest of Preferences alone", async ({ page, signIn }) => {
  const convex = await interceptConvex(page);
  await signIn();
  convex.fail(INSTRUCTIONS);
  await page.goto("/settings");
  await expect(page.getByText("Your instructions couldn't load.")).toBeVisible();
  await expect(page.getByRole("radiogroup", { name: "Theme" })).toBeVisible();

  convex.heal(INSTRUCTIONS);
  await tryAgain(page);
  await expect(page.getByLabel("Instructions for FES AI")).toBeEnabled();
});

test("a key that can't load leaves the list of models alone", async ({ page, signIn }) => {
  const convex = await interceptConvex(page);
  await signIn();
  convex.fail(KEY);
  await page.goto("/settings/models");
  await expect(page.getByRole("switch", { name: "Show Auto in the model menu" })).toBeVisible();
  const advanced = page.getByRole("button", { name: /^Advanced/ });
  await advanced.click();
  await expect(page.getByText("Your OpenRouter key couldn't load.")).toBeVisible();

  convex.heal(KEY);
  await tryAgain(page);
  await expect(page.getByLabel("OpenRouter API key")).toBeVisible();
  await expect(advanced).toHaveAttribute("aria-expanded", "true");
});

test("a link to a key that can't load still opens it", async ({ page, signIn }) => {
  const convex = await interceptConvex(page);
  await signIn();
  convex.fail(KEY);
  await page.goto("/settings/models#openrouter-key");
  await expect(page.getByText("Your OpenRouter key couldn't load.")).toBeVisible();
});
