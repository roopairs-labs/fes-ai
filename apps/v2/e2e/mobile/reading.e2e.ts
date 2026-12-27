import type { Locator, Page } from "@playwright/test";

import { expect, test } from "../support/fixtures";
import type { Reply } from "../support/model";

/* What people have to read at phone and tablet size: whole words, and nothing
   past the edge of the screen. */

const PHONE = { viewport: { width: 375, height: 667 }, isMobile: true, hasTouch: true };
/* Held upright. The sidebar takes a third of this. */
const TABLET = { viewport: { width: 768, height: 1024 }, isMobile: true, hasTouch: true };

/** The words in here that the end of a line cuts in two. */
function brokenWords(area: Locator) {
  return area.evaluate((element) => {
    const broken: string[] = [];
    const texts = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    while (texts.nextNode()) {
      const text = texts.currentNode as Text;
      for (const { 0: word, index } of text.data.matchAll(/[\p{L}\p{N}]+/gu)) {
        const range = document.createRange();
        range.setStart(text, index);
        range.setEnd(text, index + word.length);
        const lines = new Set([...range.getClientRects()].map(({ top }) => Math.round(top)));
        if (lines.size > 1) broken.push(word);
      }
    }
    return broken;
  });
}

async function ask(page: Page, question: string) {
  await page.goto("/");
  await page.getByPlaceholder("Ask anything").fill(question);
  await page.getByRole("button", { name: "Send message" }).click();
}

/** Has FES AI write this table in a document, which opens by itself. */
async function openTable(page: Page, setReply: (reply: Reply) => Promise<void>, question: string, rows: string[]) {
  await setReply({
    to: question,
    steps: [
      { tool: "createDocument", input: { title: "Monday kitchen walk", content: rows.join("\n") } },
      { text: "Here is the walk." },
    ],
  });
  await ask(page, question);
  await expect(page.getByText("Here is the walk.")).toBeAttached();
  const table = page.locator(".ProseMirror").getByRole("table");
  await expect(table).toBeVisible();
  return table;
}

test.describe("on a tablet", () => {
  test.use(TABLET);

  test("app names on Integrations stay whole", async ({ page, signIn }) => {
    await signIn();
    await page.goto("/integrations");
    await expect(page.getByRole("button", { name: "Connect MaintainX" })).toBeVisible();
    expect(await brokenWords(page.getByRole("main"))).toEqual([]);
  });

  test("names and emails on Team stay whole", async ({ page, signIn }) => {
    const { email } = await signIn({ firstName: "Alexandria", lastName: "Montgomery" });
    await page.goto("/team");
    const person = page.getByRole("listitem").filter({ hasText: email });
    await expect(person).toBeVisible();
    expect(await brokenWords(person)).toEqual([]);
  });

  test("an agent's buttons stay on its card", async ({ page, signIn }) => {
    await signIn();
    await page.goto("/agents");
    const card = page.getByRole("article").first();
    const copy = card.getByRole("button", { name: "Copy and edit" });
    await expect(copy).toBeVisible();
    const [edge, button] = [(await card.boundingBox())!, (await copy.boundingBox())!];
    expect(button.x + button.width).toBeLessThan(edge.x + edge.width);
  });
});

test.describe("on a phone", () => {
  test.use(PHONE);

  test("a long email in Settings can be read to the end", async ({ page, signIn }) => {
    const { email } = await signIn({ firstName: "Alexandria", lastName: "Montgomery-Castellanos" });
    await page.goto("/settings/account");
    const address = page.getByText(email);
    await address.scrollIntoViewIfNeeded();
    await expect(address).toBeInViewport({ ratio: 0.99 });
    await expect(page.getByText("Email", { exact: true })).toBeInViewport({ ratio: 0.99 });
    await expect(page.getByText("Email", { exact: true })).toBeVisible();
  });

  test("an agent with a long name fits the screen", async ({ page, signIn }) => {
    const name = "Walk-in Cooler and Freezer Troubleshooter for Every Kitchen";
    await signIn();
    await page.goto("/agents");
    await page.getByRole("button", { name: "New agent" }).tap();
    const form = page.getByRole("dialog", { name: "New agent" });
    await form.getByLabel("Name").fill(name);
    await form.getByLabel(/^Goal and instructions/).fill("Start with the safe checks.");
    await form.getByRole("button", { name: "Create agent" }).tap();
    await expect(form).toBeHidden();

    const card = page.getByRole("article").filter({ hasText: name });
    await card.scrollIntoViewIfNeeded();
    await expect(card).toBeInViewport({ ratio: 0.99 });
  });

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

  test("search names a chat that is in a folder with a long name", async ({ page, setReply, signIn }) => {
    const question = "What does E34 mean on our combi oven?";
    await setReply({ to: question, title: "Combi oven error E34", steps: [{ text: "Check the drain first." }] });
    await signIn();
    await ask(page, question);
    await expect(page.getByText("Check the drain first.")).toBeVisible();

    await page.goto("/history");
    await page.getByRole("button", { name: "Actions for Combi oven error E34" }).tap();
    await page.getByRole("menuitem", { name: "Move to folder" }).tap();
    await page.getByRole("menuitem", { name: "New folder…" }).tap();
    const folder = page.getByRole("dialog", { name: "New folder" });
    await folder.getByPlaceholder("Folder name").fill("Bayside Kitchen, Jack London Square, all equipment");
    await folder.getByRole("button", { name: "Create" }).tap();
    await expect(page.getByRole("button", { name: /^Bayside Kitchen/ })).toBeVisible();

    await page.getByRole("button", { name: "Search chats" }).tap();
    const found = page.getByRole("dialog").getByText("Combi oven error E34");
    await expect(found).toBeVisible();
    expect((await found.boundingBox())!.width).toBeGreaterThan(100);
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
