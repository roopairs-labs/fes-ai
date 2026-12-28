import type { Locator, Page } from "@playwright/test";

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

  test("a long word in a table heading, which is bold, stays whole too", async ({ page, setReply, signIn }) => {
    await signIn();
    const table = await openTable(page, setReply, "Write our Monday temperature log as a document with a table.", [
      "| Station | Temperature reading | Temperature limit | Who |",
      "| --- | --- | --- | --- |",
      "| Walk-in cooler | 38 F | 41 F | Opening manager |",
    ]);
    expect(await brokenWords(table)).toEqual([]);
    const indent = await table.getByText("Temperature reading").evaluate((heading) => {
      const range = document.createRange();
      const text = heading.firstChild!;
      const left = (word: string) => {
        const at = text.textContent!.indexOf(word);
        range.setStart(text, at);
        range.setEnd(text, at + word.length);
        return range.getBoundingClientRect().left;
      };
      return left("reading") - left("Temperature");
    });
    /* A space that no longer fits beside the word moves to the next line and indents it. */
    expect(indent).toBeCloseTo(0, 0);
  });
});

/** Moves the right edge of this cell's column sideways, and returns where the mouse let go. */
async function dragEdge(page: Page, cell: Locator, by: number) {
  /* Waits for the panel to stop moving. */
  await cell.hover();
  const { x, y, width, height } = (await cell.boundingBox())!;
  const edge = x + width;
  await page.mouse.move(edge - 1, y + height / 2);
  await page.mouse.down();
  await page.mouse.move(edge - 1 + by, y + height / 2, { steps: 5 });
  await page.mouse.up();
  return edge + by;
}

const rightEdge = async (cell: Locator) => {
  const { x, width } = (await cell.boundingBox())!;
  return x + width;
};

test("on a computer, a table's column still ends where the mouse lets go of it", async ({ page, setReply, signIn }) => {
  await signIn();
  const table = await openTable(page, setReply, "Write our Monday kitchen walk as a table with two columns.", [
    "| Station | Reading |",
    "| --- | --- |",
    "| Walk-in cooler | 38 F |",
  ]);
  const cell = table.getByRole("cell", { name: "Walk-in cooler" });
  const mouse = await dragEdge(page, cell, -40);
  expect(Math.abs((await rightEdge(cell)) - mouse)).toBeLessThan(3);
});

test("dragging a column of a wide table leaves the others as they are", async ({ page, setReply, signIn }) => {
  await signIn();
  const table = await openTable(page, setReply, "Write our Monday kitchen walk as a table with a column per day.", [
    "| Mon | Tue | Wed | Thu | Fri | Sat | Sun |",
    "| --- | --- | --- | --- | --- | --- | --- |",
    "| 38 F | 37 F | 39 F | 38 F | 36 F | 38 F | 37 F |",
  ]);
  const widths = () => table.locator("th").evaluateAll((cells) => cells.map((cell) => cell.getBoundingClientRect().width));
  const hidden = () => table.evaluate(({ parentElement: box }) => box!.scrollWidth - box!.clientWidth);
  const wednesday = table.locator("th").nth(2);

  for (const by of [40, -80]) {
    const [before, room] = [await widths(), await hidden()];
    const mouse = await dragEdge(page, wednesday, by);
    const wanted = before.map((width, column) => (column === 2 ? width + by : width));
    (await widths()).forEach((width, column) => expect(Math.abs(width - wanted[column])).toBeLessThan(3));
    expect(Math.abs((await rightEdge(wednesday)) - mouse)).toBeLessThan(3);
    expect(Math.abs((await hidden()) - (room + by))).toBeLessThan(3);
  }
});
