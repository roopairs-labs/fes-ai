import type { Page } from "@playwright/test";

import { expect, test } from "./support/fixtures";

/* "Add to chat" sits above the text selected in a document, or below it when
   the top of the document would cut the button off. */

/** It opens by itself only when the page is quick enough to see it being written. */
const openDocument = (page: Page, title: string) => page.getByRole("button", { name: `${title} Document Open` }).click();

const steps = Array.from({ length: 40 }, (_, index) => `Step ${index + 1}: wipe it down.`);

test("Add to chat shows whole on the top line of a document", async ({ browserName, page, setReply, signIn }) => {
  const question = `Write a fryer checklist for ${browserName}.`;
  await setReply({
    to: question,
    steps: [
      { tool: "createDocument", input: { title: "Fryer checklist", content: steps.join("\n\n") } },
      { text: "It is open beside the chat." },
    ],
  });
  await signIn();
  await page.goto("/");
  await page.getByPlaceholder("Ask anything").fill(question);
  await page.getByPlaceholder("Ask anything").press("Enter");
  await openDocument(page, "Fryer checklist");

  const editor = page.locator('.ProseMirror[contenteditable="true"]');
  const button = page.getByRole("button", { name: "Add to chat" });
  const word = { position: { x: 10, y: 10 } };
  /* The editor puts its cursor back just after it first gets focus, which can
     undo a double-click on a busy page. */
  await editor.getByText(steps[2]).click();
  await expect(editor).toBeFocused();
  await editor.getByText(steps[0]).dblclick(word);
  await expect(button).toBeInViewport({ ratio: 0.99 });

  await editor.getByText(steps[20]).evaluate((line) => line.scrollIntoView({ block: "start" }));
  await editor.getByText(steps[20]).dblclick(word);
  await expect(button).toBeInViewport({ ratio: 0.99 });
  await button.click();
  await expect(page.getByPlaceholder("Ask anything")).toHaveValue(/> Step/);
});

test("Add to chat leaves a word at the end of a long line readable", async ({ browserName, page, setReply, signIn }) => {
  const question = `Write a cooler checklist for ${browserName}.`;
  const line = "Wipe it all down and dry it off so ice does not get on it, ".repeat(6);
  await setReply({
    to: question,
    steps: [
      { tool: "createDocument", input: { title: "Cooler checklist", content: [...steps.slice(0, 5), line, ...steps].join("\n\n") } },
      { text: "It is open beside the chat." },
    ],
  });
  await signIn();
  await page.goto("/");
  await page.getByPlaceholder("Ask anything").fill(question);
  await page.getByPlaceholder("Ask anything").press("Enter");
  await openDocument(page, "Cooler checklist");

  const editor = page.locator('.ProseMirror[contenteditable="true"]');
  const button = page.getByRole("button", { name: "Add to chat" });
  await editor.getByText(steps[2]).first().click();
  await expect(editor).toBeFocused();
  /* The word that ends furthest to the right. */
  await editor.getByText(line.trim()).evaluate((element) => {
    const text = element.firstChild!;
    const words = [...text.textContent!.matchAll(/\S+/g)].map((word) => {
      const range = document.createRange();
      range.setStart(text, word.index);
      range.setEnd(text, word.index + word[0].length);
      return range;
    });
    const right = (word: Range) => word.getBoundingClientRect().right;
    const last = words.reduce((found, word) => (right(word) > right(found) ? word : found));
    getSelection()!.setBaseAndExtent(text, last.startOffset, text, last.endOffset);
  });
  await expect(button).toBeInViewport({ ratio: 0.99 });
  await expect
    .poll(() =>
      button.evaluate((element) => {
        const word = getSelection()!.getRangeAt(0).getBoundingClientRect();
        return word.top - element.getBoundingClientRect().bottom;
      }),
    )
    .toBeGreaterThan(0);
});
