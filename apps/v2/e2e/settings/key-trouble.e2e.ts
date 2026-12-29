import type { Page } from "@playwright/test";

import { expect, test } from "../support/fixtures";
import { sendKey } from "./helpers";

/* A saved OpenRouter key that isn't working. Every screen that asks other
   people to add a key says what's wrong with this one. What OpenRouter says
   about a key is in the key (support/model.ts). */

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

async function saveKeyUnchecked(page: Page, key: string) {
  await page.goto("/settings/models#openrouter-key");
  await page.getByLabel("OpenRouter API key").fill(key);
  await sendKey(page);
  await expect(page.getByText("Not checked yet")).toBeVisible();
}

async function expectTrouble(page: Page, trouble: string) {
  const asksForKey = page.getByText(/add your (own OpenRouter )?key/i);

  await page.goto("/");
  await button(page, "Choose model").click();
  await expect(page.getByText(`Free tier. ${trouble}, so every reply runs on`)).toBeVisible();
  await expect(asksForKey).toHaveCount(0);
  await button(page, "Check your key for every model").click();
  await expect(page).toHaveURL("/settings/models#openrouter-key");

  for (const path of ["/settings/usage", "/settings/billing"]) {
    await page.goto(path);
    await expect(page.getByText(`${trouble}, so every reply runs on one fast model.`)).toBeVisible();
    await expect(asksForKey).toHaveCount(0);
  }

  await page.goto("/pricing");
  await expect(page.getByText(`${trouble}. Check your key in Settings > Models.`)).toBeVisible();
  await expect(asksForKey).toHaveCount(0);

  await page.goto("/");
  await page.getByPlaceholder("Ask anything").pressSequentially("/lock");
  await page.getByRole("menuitem", { name: "Lock this chat" }).click();
  await expect(page.getByText(`${trouble}. Locked chats need a key that works.`)).toBeVisible();
  await expect(asksForKey).toHaveCount(0);
  await expect(button(page, "Check your key")).toBeVisible();
}

test("a key OpenRouter couldn't be asked about yet", async ({ page, signIn }) => {
  await signIn();
  await saveKeyUnchecked(page, "outage-key-0001");
  await expectTrouble(page, "We haven't been able to check your OpenRouter key yet");
});

test("a key OpenRouter turned down", async ({ page, signIn }) => {
  await signIn();
  await saveKeyUnchecked(page, `outage-refused-${crypto.randomUUID()}`);
  await button(page, "Check again").click();
  await expect(page.getByText("OpenRouter turned this key down")).toBeVisible();
  await expectTrouble(page, "OpenRouter turned your key down");
});
