import type { Page } from "@playwright/test";

import { expect, test } from "./support/fixtures";

/* Where the message box offers voice input: its button while the box is empty,
   and a row in the plus menu. */

const voiceButton = (page: Page) => page.getByRole("button", { name: "Start voice input" });

async function plusMenu(page: Page) {
  await page.getByRole("button", { name: /^Attach files/ }).click();
  const rows = page.getByRole("menuitem");
  await expect(rows.filter({ hasText: "Attach files" })).toBeVisible();
  const names = await rows.allInnerTexts();
  await page.keyboard.press("Escape");
  await expect(rows).toHaveCount(0);
  return names;
}

async function expectVoiceInput(page: Page) {
  await expect(voiceButton(page)).toBeVisible();
  expect(await plusMenu(page)).toContain("Voice input");
  await voiceButton(page).click();
  await expect(page.getByText("FES AI needs your microphone to hear you.")).toBeVisible();
  await page.getByRole("button", { name: "Cancel voice input" }).click();
  await expect(voiceButton(page)).toBeVisible();
}

/* WebKit on Linux can't record. Nothing is recorded here, so both browsers only
   say they can. */
test.beforeEach(async ({ page, signIn }) => {
  await page.addInitScript(() => {
    Object.assign(window, { MediaRecorder: class {} });
    const stand = (name: string, value: object) => Object.defineProperty(navigator, name, { configurable: true, value });
    stand("mediaDevices", { getUserMedia: () => new Promise(() => {}) });
    stand("permissions", { query: async () => ({ state: "prompt" }) });
  });
  await signIn();
  await page.goto("/");
});

test("a chat offers voice input, and a locked one doesn't", async ({ browserName, page, setReply }) => {
  await expectVoiceInput(page);

  const question = `Why is my fryer slow? Asked in ${browserName}.`;
  await setReply({ to: question, steps: [{ text: "Check the gas pressure first." }] });
  const messageBox = page.getByPlaceholder("Ask anything");
  await messageBox.fill(question);
  await messageBox.press("Enter");
  await expect(page.getByText("Check the gas pressure first.")).toBeVisible();
  await expect(voiceButton(page)).toBeVisible();

  await messageBox.fill("/lock");
  await page.getByRole("menuitem", { name: "Lock this chat" }).click();
  const lock = page.getByRole("dialog", { name: "Lock this chat" });
  await lock.getByRole("button", { name: "Set a password" }).click();
  await lock.getByLabel("Password", { exact: true }).fill("a long walk-in cooler");
  await lock.getByLabel("Confirm password").fill("a long walk-in cooler");
  await lock.getByRole("button", { name: "Lock this chat" }).click();
  await lock.getByRole("button", { name: "Download" }).click();
  await lock.getByRole("button", { name: "I saved it" }).click();
  await lock.getByRole("button", { name: "Continue" }).click();

  await expect(page.getByPlaceholder("Ask anything (locked chat)")).toBeVisible();
  await expect(page.getByRole("button", { name: "Send message" })).toBeVisible();
  await expect(voiceButton(page)).toHaveCount(0);
  expect(await plusMenu(page)).toEqual(["Attach files"]);
});

test("an incognito chat offers voice input", async ({ page }) => {
  await page.getByRole("button", { name: "Go incognito" }).click();
  await expect(page.getByPlaceholder("Ask incognito")).toBeVisible();
  await expectVoiceInput(page);
});
