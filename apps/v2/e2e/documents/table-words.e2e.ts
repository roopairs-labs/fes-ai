import type { Page } from "@playwright/test";

import { brokenWords } from "../support/broken-words";
import { expect, test } from "../support/fixtures";
import type { Reply } from "../support/model";

/** Has FES AI write this table in a document, and opens it. */
async function openTable(page: Page, setReply: (reply: Reply) => Promise<void>, question: string, rows: string[]) {
  await setReply({
    to: question,
    steps: [
      { tool: "createDocument", input: { title: "Monday kitchen walk", content: rows.join("\n") } },
      { text: "Here is the walk." },
    ],
  });
  await page.goto("/");
  await page.getByPlaceholder("Ask anything").fill(question);
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByText("Here is the walk.")).toBeAttached();

  /* It opens by itself while it is being written, unless the reply was done
     before the page heard of it. */
  const isOpen = await page.getByRole("button", { name: "Close document" }).isVisible();
  if (!isOpen) await page.getByRole("button", { name: /Monday kitchen walk/ }).click();
  const table = page.locator(".ProseMirror").getByRole("table");
  await expect(table).toBeVisible();
  return table;
}

test.describe("on a phone", () => {
  test.use({ viewport: { width: 375, height: 667 }, isMobile: true, hasTouch: true });

  test("a table in a document keeps its words whole and scrolls sideways", async ({ page, setReply, signIn }) => {
    await signIn();
    const table = await openTable(page, setReply, "Write our Monday kitchen walk as a document with a table.", [
      "| Station | What to check | Who | Reading | Notes |",
      "| --- | --- | --- | --- | --- |",
      "| Walk-in cooler | Box temperature | Opening manager | 38 F | Gasket worn |",
    ]);
    expect(await brokenWords(table)).toEqual([]);
    const last = table.getByText("Gasket worn");
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport({ ratio: 0.99 });
  });
});

test("on a computer, a table's column still ends where the mouse lets go of it", async ({ page, setReply, signIn }) => {
  await signIn();
  const table = await openTable(page, setReply, "Write our Monday kitchen walk as a table with two columns.", [
    "| Station | Reading |",
    "| --- | --- |",
    "| Walk-in cooler | 38 F |",
  ]);
  const cell = table.getByRole("cell", { name: "Walk-in cooler" });
  /* Waits for the panel to stop moving. */
  await cell.hover();
  const { x, y, width, height } = (await cell.boundingBox())!;
  const edge = x + width;
  await page.mouse.move(edge - 1, y + height / 2);
  await page.mouse.down();
  await page.mouse.move(edge - 41, y + height / 2, { steps: 5 });
  await page.mouse.up();
  const after = (await cell.boundingBox())!;
  expect(Math.abs(after.x + after.width - (edge - 40))).toBeLessThan(3);
});
