import type { Locator, Page } from "@playwright/test";

import { expect, test } from "../support/fixtures";
import type { Reply } from "../support/model";

const LOG = "Cooler log\n\n| Unit | Temp |\n| --- | --- |\n| Cooler 1 | 38 F |\n\nEnd of log.";
const BARE = "| Unit | Temp |\n| --- | --- |\n| Cooler 1 | 38 F |";
const SHEET =
  '<table><tr><td colspan="100%">March</td></tr><tr><td>Site</td><td>Hours</td></tr><tr><td>Oakland</td><td>41</td></tr></table>';
const CELLS = [
  ["Fremont", "", "Unit", "Temp", "Cooler 1, by the door checked at noon", "38 F"],
  ["March", "", "Site", "Hours", "Oakland", "41"],
].flat();

/** Has FES AI write the log, and returns its editor once it can be typed in. */
async function openLog(page: Page, setReply: (reply: Reply) => Promise<void>, question: string, content = LOG) {
  await setReply({
    to: question,
    steps: [
      { tool: "createDocument", input: { title: "Cooler log sheet", content } },
      { text: "It is open beside the chat." },
    ],
  });
  await page.goto("/");
  await page.getByPlaceholder("Ask anything").fill(question);
  await page.getByPlaceholder("Ask anything").press("Enter");
  await expect(page.getByText("It is open beside the chat.")).toBeVisible();

  /* It opens by itself while it is being written, unless the reply was done
     before the page heard of it. */
  const editor = page.locator('.ProseMirror[contenteditable="true"]');
  const isOpen = await page.getByRole("button", { name: "Close document" }).isVisible();
  if (!isOpen) await page.getByRole("button", { name: /Cooler log sheet/ }).click();
  await expect(editor.locator("th, td")).toHaveCount(4);
  return editor;
}

test("a document keeps its tables after they're edited", async ({ browserName, page, setReply, signIn }) => {
  await signIn();
  const editor = await openLog(page, setReply, `Start a temperature sheet for ${browserName}.`);
  const cells = editor.locator("th, td");

  /* The editor learns where a click put the caret a few frames later, and at
     once when something is typed. So something is typed before each key or
     paste that the editor handles itself. */
  await editor.getByText("Cooler 1").click();
  await page.keyboard.press("End");
  await page.keyboard.type(", by the door");
  await page.keyboard.press("Enter");
  await page.keyboard.type("checked at noon");

  await editor.getByText("Unit").click();
  await page.getByRole("button", { name: "Add row above" }).click();
  await page.keyboard.press("ArrowUp");
  await page.keyboard.type("Fremont");

  await editor.getByText("End of log.").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Hours by site:");
  await editor.evaluate((element, html) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/html", html);
    element.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  }, SHEET);
  await expect(editor.getByText("Oakland")).toBeVisible();

  /* The save goes out 0.6 seconds after the last change. */
  await page.waitForTimeout(2000);
  await page.reload();
  await page.getByRole("button", { name: /Cooler log sheet/ }).click();
  await expect(cells).toHaveText(CELLS, { useInnerText: true });
});

test("a dialog covers a table's buttons", async ({ browserName, page, setReply, signIn }) => {
  await signIn();
  const editor = await openLog(page, setReply, `Start a walk-in temperature sheet for ${browserName}.`);
  await editor.getByText("Cooler 1").click();
  const place = await page.getByRole("button", { name: "Delete table" }).boundingBox();
  const inFront = () =>
    page.evaluate(
      ({ x, y, width, height }) =>
        document.elementFromPoint(x + width / 2, y + height / 2)?.closest("button")?.ariaLabel,
      place!,
    );
  expect(await inFront()).toBe("Delete table");
  await page.keyboard.press("ControlOrMeta+k");
  await expect(page.getByRole("dialog")).toBeVisible();
  expect(await inFront()).not.toBe("Delete table");
});

/** Types in a cell until its words need more lines, and checks after each word
 *  that the table's buttons are clear of the cell. */
async function typeBesideButtons(page: Page, cell: Locator) {
  await cell.click();
  await page.keyboard.press("End");
  const buttons = page.getByRole("button", { name: "Delete table" }).locator("..");
  const { height } = (await cell.boundingBox())!;
  for (const word of " by the back door, checked at noon and again before we close".split(/(?= )/)) {
    await page.keyboard.type(word);
    const covered = async () => {
      const [strip, box] = [(await buttons.boundingBox())!, (await cell.boundingBox())!];
      return strip.y < box.y + box.height && box.y < strip.y + strip.height;
    };
    await expect.poll(covered, { message: `the buttons cover the cell at "${word}"` }).toBe(false);
  }
  expect((await cell.boundingBox())!.height).toBeGreaterThan(height);
}

/** With a table first in the document there is no room above it: the buttons
 *  have to stay off the toolbar there, and off the table. */
async function typeInFirstTable(page: Page, editor: Locator) {
  const buttons = page.getByRole("button", { name: "Delete table" }).locator("..");
  const panel = page.locator("[data-panel-scroll]").filter({ has: editor });
  for (const cell of [editor.locator("th").first(), editor.locator("td").first()]) {
    await cell.click();
    await page.keyboard.press("End");
    await page.keyboard.type(" by the back door");
    const covered = async () => {
      const strip = (await buttons.boundingBox())!;
      const below = (await panel.boundingBox())!;
      const table = (await editor.getByRole("table").boundingBox())!;
      return {
        toolbar: strip.y < below.y,
        table: strip.y < table.y + table.height && table.y < strip.y + strip.height,
      };
    };
    await expect.poll(covered).toEqual({ toolbar: false, table: false });
  }
}

test("a table at the top of a document keeps its buttons off the toolbar and the words", async ({ browserName, page, setReply, signIn }) => {
  await signIn();
  await typeInFirstTable(page, await openLog(page, setReply, `Start a bare sheet for ${browserName}.`, BARE));
});

test("a table's buttons stay clear of the cell someone types in", async ({ browserName, page, setReply, signIn }) => {
  await signIn();
  const editor = await openLog(page, setReply, `Start a freezer temperature sheet for ${browserName}.`);
  await typeBesideButtons(page, editor.locator("th").last());
  await typeBesideButtons(page, editor.locator("td").first());
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("a table's buttons stay clear of the cell too", async ({ browserName, page, setReply, signIn }) => {
    await signIn();
    const editor = await openLog(page, setReply, `Start a pocket freezer sheet for ${browserName}.`);
    await typeBesideButtons(page, editor.locator("td").first());
  });

  test("a table at the top keeps its buttons off the toolbar and the words", async ({ browserName, page, setReply, signIn }) => {
    await signIn();
    await typeInFirstTable(page, await openLog(page, setReply, `Start a bare pocket sheet for ${browserName}.`, BARE));
  });

  test("a table's buttons are in front of the document", async ({ browserName, page, setReply, signIn }) => {
    await signIn();
    const editor = await openLog(page, setReply, `Start a pocket temperature sheet for ${browserName}.`);
    await editor.getByText("Cooler 1").click();
    await page.getByRole("button", { name: "Add row below" }).click();
    await expect(editor.locator("tr")).toHaveCount(3);
  });
});
