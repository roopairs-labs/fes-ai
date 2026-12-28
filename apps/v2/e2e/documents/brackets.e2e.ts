import type { Page } from "@playwright/test";

import { expect, test } from "../support/fixtures";

/* What someone writes in square brackets is still there after an edit and a
   reload, and a formula is still a formula. */

const CHECKLIST = "Clean the coil [see note 2] first.\n\n- [ ] Fan\n- [x] Belt\n\nLoad: \\[Q = m c_p \\Delta T\\]";

const editorOf = (page: Page) => page.locator('.ProseMirror[contenteditable="true"]');

async function open(page: Page) {
  await page.getByRole("button", { name: /Checklist/ }).first().click();
  await expect(editorOf(page)).toBeVisible();
}

test("square brackets in a document stay after an edit and a reload", async ({ browserName, page, setReply, signIn }) => {
  await signIn();
  const question = `Write a checklist for ${browserName}.`;
  await setReply({
    to: question,
    steps: [
      { tool: "createDocument", input: { title: "Checklist", content: CHECKLIST } },
      { text: "It is open beside the chat." },
    ],
  });
  await page.goto("/");
  await page.getByPlaceholder("Ask anything").fill(question);
  await page.getByPlaceholder("Ask anything").press("Enter");
  await expect(page.getByText("It is open beside the chat.")).toBeVisible();
  await page.reload();
  await open(page);

  const lines = editorOf(page).locator("p");
  const formula = editorOf(page).locator(".katex");
  await expect(formula).toHaveCount(1);

  /* Twice, because the first save is what the second one starts from. */
  let written = "Clean the coil [see note 2] first.";
  for (const words of [" Then [ ] dry it.", " Log [x = 5]."]) {
    await editorOf(page).focus();
    await page.waitForTimeout(100);
    await editorOf(page).getByText("Clean the coil").click();
    await page.keyboard.press("End");
    await page.waitForTimeout(100);
    await page.keyboard.type(words);
    written += words;
    /* The save goes out 0.6 seconds after the last key. */
    await page.waitForTimeout(1500);
    await page.reload();
    await open(page);
    await expect(lines.first()).toHaveText(written);
    await expect(lines.nth(1)).toHaveText("[ ] Fan");
    await expect(lines.nth(2)).toHaveText("[x] Belt");
    await expect(formula).toHaveCount(1);
  }
});
