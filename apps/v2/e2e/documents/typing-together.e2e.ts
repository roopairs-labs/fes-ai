import type { Page } from "@playwright/test";
import { api } from "@whirl/backend/convex/_generated/api";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";
import { ConvexHttpClient } from "convex/browser";

import { interceptConvex } from "../support/convex-traffic";
import { expect, test } from "../support/fixtures";
import type { Reply, Step } from "../support/model";
import type { Person } from "../support/people";
import { CONVEX_URL, OUTSIDE_URL } from "../support/server";

/* FES AI changes a document while someone is typing in it. Both stay, on the
   screen and in the saved copy. */

const LIST = "Eggs: 10 dozen.\n\nMilk: 6 gallons.\n\nButter: 4 pounds.";
const SAVE = api.documents.updateDocumentContent;
const BOTH_KEPT = "The same words were changed twice at once";

type SetReply = (reply: Reply) => Promise<void>;
type Edit = { find: string; replace: string };

const editorOf = (page: Page) => page.locator('.ProseMirror[contenteditable="true"]');

async function ask(page: Page, question: string) {
  await page.getByPlaceholder("Ask anything").fill(question);
  await page.getByPlaceholder("Ask anything").press("Enter");
}

/** Has FES AI write a document beside the chat, and reads it as its owner. */
async function writeDocument(page: Page, who: Person, setReply: SetReply, create: Step) {
  const question = `Write it down ${who.id}`;
  await setReply({ to: question, steps: [create, { text: "It is open beside the chat." }] });
  await page.goto("/");
  await ask(page, question);
  await expect(page.getByText("It is open beside the chat.")).toBeVisible();
  /* It opens by itself only if the page saw it being written. */
  if (!(await page.getByRole("button", { name: "Close document" }).isVisible())) {
    await page.getByRole("button", { name: /Open$/ }).click();
  }

  const backend = new ConvexHttpClient(CONVEX_URL);
  backend.setAuth(await (await fetch(`${OUTSIDE_URL}/token?user=${who.id}`)).text());
  const threadId = page.url().split("/thread/")[1] as Id<"threads">;
  const { documents } = await backend.query(api.threads.getThreadArtifacts, { threadId });
  const documentId = documents[0].id as Id<"documents">;
  let asked = 0;

  return {
    saved: async () => (await backend.query(api.documents.getDocument, { documentId }))?.content,
    /** Asks for changes. Each step of the reply makes some, `wait` ms after the last. */
    async change(steps: Edit[][], wait = 700) {
      const request = `Change it ${who.id} ${(asked += 1)}`;
      const done = `Done, that is change ${asked}.`;
      await setReply({
        to: request,
        steps: [
          ...steps.map((edits) => ({ wait, tool: "editDocument", input: { documentId, edits } })),
          { text: done },
        ],
      });
      await ask(page, request);
      return done;
    },
  };
}

const writeList = (page: Page, who: Person, setReply: SetReply, content = LIST) =>
  writeDocument(page, who, setReply, { tool: "createDocument", input: { title: "Order list", content } });

/** Puts the caret at the end of a line. The editor moves its own caret just
 *  after it first gets the focus, so it is focused first. */
async function clickEndOf(page: Page, text: string) {
  await editorOf(page).focus();
  await page.waitForTimeout(100);
  await editorOf(page).getByText(text).click();
  await page.keyboard.press("End");
  await page.waitForTimeout(100);
}

/** Types without a pause until `until` shows, and for a moment after. */
async function typeUntil(page: Page, until: string): Promise<string> {
  let typed = "";
  for (let after = 0; after < 2; ) {
    if (typed.length > 1500) throw new Error(`"${until}" never showed`);
    const words = ` word${typed.length}`;
    await page.keyboard.type(words, { delay: 45 });
    typed += words;
    if (await page.getByText(until).isVisible()) after += 1;
  }
  return typed;
}

/** What the document says after a reload. */
async function reopened(page: Page, title = /Order list/) {
  await page.reload();
  await page.getByRole("button", { name: title }).first().click();
  await expect(editorOf(page)).toBeVisible();
  return editorOf(page);
}

test("typing in another paragraph keeps a change FES AI makes", async ({ page, setReply, signIn }) => {
  const list = await writeList(page, await signIn(), setReply);
  const done = await list.change([[{ find: "6 gallons", replace: "8 gallons" }]]);
  await clickEndOf(page, "Butter: 4 pounds.");
  const typed = await typeUntil(page, done);

  const lines = ["Eggs: 10 dozen.", "Milk: 8 gallons.", `Butter: 4 pounds.${typed}`];
  await expect(editorOf(page).locator("p")).toHaveText(lines);
  await expect.poll(list.saved).toBe(lines.join("\n\n"));
  await expect((await reopened(page)).locator("p")).toHaveText(lines);
});

test("typing in the same paragraph keeps it too", async ({ page, setReply, signIn }) => {
  const list = await writeList(page, await signIn(), setReply);
  const done = await list.change([[{ find: "6 gallons", replace: "8 gallons" }]]);
  await clickEndOf(page, "Milk: 6 gallons.");
  const typed = await typeUntil(page, done);

  const lines = ["Eggs: 10 dozen.", `Milk: 8 gallons.${typed}`, "Butter: 4 pounds."];
  await expect(editorOf(page).locator("p")).toHaveText(lines);
  await expect.poll(list.saved).toBe(lines.join("\n\n"));
  await expect((await reopened(page)).locator("p")).toHaveText(lines);
});

test("every change of a longer reply stays, around the person's caret", async ({ page, setReply, signIn }) => {
  const list = await writeList(page, await signIn(), setReply);
  const done = await list.change([
    [
      { find: "Eggs: 10 dozen.", replace: "Eggs: 12 dozen." },
      { find: "Butter: 4 pounds.", replace: "Butter: 5 pounds.\n\nBread: 9 loaves." },
    ],
    [{ find: "Milk: 6", replace: "Whole milk: 8" }],
    [{ find: "Eggs: 12 dozen.\n\n", replace: "" }],
  ]);
  await clickEndOf(page, "Milk: 6 gallons.");
  const typed = await typeUntil(page, done);

  const lines = [`Whole milk: 8 gallons.${typed}`, "Butter: 5 pounds.", "Bread: 9 loaves."];
  await expect(editorOf(page).locator("p")).toHaveText(lines);
  await expect.poll(list.saved).toBe(lines.join("\n\n"));
  await expect((await reopened(page)).locator("p")).toHaveText(lines);
});

test("a paragraph added below doesn't split the sentence being typed", async ({ page, setReply, signIn }) => {
  const list = await writeList(page, await signIn(), setReply);
  /* Late enough that part of the sentence is saved by then. */
  const done = await list.change(
    [
      [{ find: "Butter: 4 pounds.", replace: "Butter: 5 pounds.\n\nBread: 9 loaves." }],
      [{ find: "Bread: 9 loaves.", replace: "Bread: 9 loaves.\n\nTea: 2 boxes." }],
    ],
    2500,
  );
  await clickEndOf(page, "Butter: 4 pounds.");
  const typed = await typeUntil(page, done);

  const lines = ["Eggs: 10 dozen.", "Milk: 6 gallons.", `Butter: 5 pounds.${typed}`, "Bread: 9 loaves.", "Tea: 2 boxes."];
  await expect(editorOf(page).locator("p")).toHaveText(lines);
  await expect.poll(list.saved).toBe(lines.join("\n\n"));
  await expect((await reopened(page)).locator("p")).toHaveText(lines);
});

test("the same words changed twice at once are both kept, and the document says so", async ({ page, setReply, signIn }) => {
  const traffic = await interceptConvex(page);
  const list = await writeList(page, await signIn(), setReply);
  /* The person's change is on its way when FES AI makes its own. */
  traffic.hold(SAVE);
  await clickEndOf(page, "Milk: 6 gallons.");
  for (let key = 0; key < "6 gallons.".length; key += 1) await page.keyboard.press("Backspace");
  await page.keyboard.type("7 crates.", { delay: 40 });
  await expect.poll(() => traffic.isHeld(SAVE)).toBe(true);
  const done = await list.change([[{ find: "6 gallons", replace: "8 gallons" }]]);
  await expect(page.getByText(done)).toBeVisible();
  traffic.release(SAVE);

  const lines = ["Eggs: 10 dozen.", "Milk: 8 gallons.", "Milk: 7 crates.", "Butter: 4 pounds."];
  await expect(editorOf(page).locator("p")).toHaveText(lines);
  await expect(page.getByText(BOTH_KEPT)).toBeVisible();
  await expect.poll(list.saved).toBe(lines.join("\n\n"));
  await expect((await reopened(page)).locator("p")).toHaveText(lines);
});

test("a number typed over while FES AI works never becomes a third one", async ({ page, setReply, signIn }) => {
  const list = await writeList(page, await signIn(), setReply);
  /* Long enough for the person's number to be saved first. */
  const done = await list.change([[{ find: "Milk: 6", replace: "Milk: 8" }], [{ find: "Eggs: 10", replace: "Eggs: 12" }]], 2500);
  await clickEndOf(page, "Milk: 6 gallons.");
  for (let key = 0; key < " gallons.".length; key += 1) await page.keyboard.press("ArrowLeft");
  await page.keyboard.type("0", { delay: 40 });
  await expect.poll(list.saved).toContain("Milk: 60 gallons.");
  await expect(page.getByText(done)).toBeVisible();

  const lines = ["Eggs: 12 dozen.", "Milk: 60 gallons.", "Butter: 4 pounds."];
  await expect(editorOf(page).locator("p")).toHaveText(lines);
  await expect.poll(list.saved).toBe(lines.join("\n\n"));
  await expect((await reopened(page)).locator("p")).toHaveText(lines);
});

test("two new numbers for one are both kept whole", async ({ page, setReply, signIn }) => {
  const traffic = await interceptConvex(page);
  const list = await writeList(page, await signIn(), setReply);
  traffic.hold(SAVE);
  await clickEndOf(page, "Milk: 6 gallons.");
  for (let key = 0; key < " gallons.".length; key += 1) await page.keyboard.press("ArrowLeft");
  await page.keyboard.type(".5", { delay: 40 });
  await expect.poll(() => traffic.isHeld(SAVE)).toBe(true);
  const done = await list.change([[{ find: "Milk: 6", replace: "Milk: 8" }]]);
  await expect(page.getByText(done)).toBeVisible();
  traffic.release(SAVE);

  const lines = ["Eggs: 10 dozen.", "Milk: 8 gallons.", "Milk: 6.5 gallons.", "Butter: 4 pounds."];
  await expect(editorOf(page).locator("p")).toHaveText(lines);
  await expect(page.getByText(BOTH_KEPT)).toBeVisible();
  await expect.poll(list.saved).toBe(lines.join("\n\n"));
  await expect((await reopened(page)).locator("p")).toHaveText(lines);
});

test("a line kept twice in a paragraph of lines shows no backslash", async ({ page, setReply, signIn }) => {
  const traffic = await interceptConvex(page);
  const list = await writeList(page, await signIn(), setReply, LIST.replaceAll("\n\n", "\\\n"));
  traffic.hold(SAVE);
  await clickEndOf(page, "Milk: 6 gallons.");
  /* The click lands on the paragraph, which is on its middle line. */
  for (let key = 0; key < "6 gallons.".length; key += 1) await page.keyboard.press("Backspace");
  await page.keyboard.type("7 crates.", { delay: 40 });
  await expect.poll(() => traffic.isHeld(SAVE)).toBe(true);
  const done = await list.change([[{ find: "6 gallons", replace: "8 gallons" }]]);
  await expect(page.getByText(done)).toBeVisible();
  traffic.release(SAVE);

  const lines = ["Eggs: 10 dozen.", "Milk: 8 gallons.", "Milk: 7 crates.", "Butter: 4 pounds."];
  await expect(page.getByText(BOTH_KEPT)).toBeVisible();
  await expect.poll(list.saved).toBe(lines.join("\\\n"));
  for (const editor of [editorOf(page), await reopened(page)]) {
    await expect(editor.locator("p")).toHaveCount(1);
    await expect(editor.locator("p")).toHaveText(lines.join(""));
  }
});

test("a dropped connection loses neither side", async ({ page, setReply, signIn }) => {
  const traffic = await interceptConvex(page);
  const list = await writeList(page, await signIn(), setReply);
  const done = await list.change([[{ find: "6 gallons", replace: "8 gallons" }]]);
  await clickEndOf(page, "Butter: 4 pounds.");
  let typed = "";
  for (let cut = 0; cut < 3; cut += 1) {
    await page.keyboard.type(` before${cut}`, { delay: 45 });
    await page.waitForTimeout(650);
    await traffic.disconnect();
    await page.keyboard.type(` after${cut}`, { delay: 45 });
    typed += ` before${cut} after${cut}`;
  }
  typed += await typeUntil(page, done);

  const lines = ["Eggs: 10 dozen.", "Milk: 8 gallons.", `Butter: 4 pounds.${typed}`];
  await expect(editorOf(page).locator("p")).toHaveText(lines);
  await expect.poll(list.saved).toBe(lines.join("\n\n"));
  await expect((await reopened(page)).locator("p")).toHaveText(lines);
});

test("a slow connection loses neither side", async ({ page, setReply, signIn }) => {
  const traffic = await interceptConvex(page);
  const list = await writeList(page, await signIn(), setReply);
  traffic.hold(SAVE);
  await clickEndOf(page, "Butter: 4 pounds.");
  await page.keyboard.type(" Salted.", { delay: 45 });
  await expect.poll(() => traffic.isHeld(SAVE)).toBe(true);
  const done = await list.change([[{ find: "6 gallons", replace: "8 gallons" }]]);
  await clickEndOf(page, "Butter: 4 pounds.");
  let typed = ` Salted.${await typeUntil(page, done)}`;
  traffic.release(SAVE);
  await page.keyboard.type(" And unsalted.", { delay: 45 });
  typed += " And unsalted.";

  const lines = ["Eggs: 10 dozen.", "Milk: 8 gallons.", `Butter: 4 pounds.${typed}`];
  await expect(editorOf(page).locator("p")).toHaveText(lines);
  await expect.poll(list.saved).toBe(lines.join("\n\n"));
  await expect((await reopened(page)).locator("p")).toHaveText(lines);
});

test("leaving before FES AI's change arrives loses neither side", async ({ page, setReply, signIn }) => {
  const traffic = await interceptConvex(page);
  const list = await writeList(page, await signIn(), setReply);
  traffic.hold(SAVE);
  await clickEndOf(page, "Butter: 4 pounds.");
  await page.keyboard.type(" Salted only.", { delay: 40 });
  await expect.poll(() => traffic.isHeld(SAVE)).toBe(true);
  const done = await list.change([[{ find: "6 gallons", replace: "8 gallons" }]]);
  await expect(page.getByText(done)).toBeVisible();
  await page.getByRole("button", { name: "Close document" }).click();
  traffic.release(SAVE);

  await expect.poll(list.saved).toBe("Eggs: 10 dozen.\n\nMilk: 8 gallons.\n\nButter: 4 pounds. Salted only.");
});

test("two tabs and FES AI write in one document", async ({ context, page, setReply, signIn }) => {
  const list = await writeList(page, await signIn(), setReply);
  const second = await context.newPage();
  await second.goto(page.url());
  await second.getByRole("button", { name: /Order list/ }).first().click();
  await expect(editorOf(second)).toBeVisible();

  const done = await list.change([[{ find: "6 gallons", replace: "8 gallons" }]]);
  await clickEndOf(page, "Butter: 4 pounds.");
  await clickEndOf(second, "Eggs: 10 dozen.");
  const [here, there] = await Promise.all([typeUntil(page, done), typeUntil(second, done)]);

  const lines = [`Eggs: 10 dozen.${there}`, "Milk: 8 gallons.", `Butter: 4 pounds.${here}`];
  await expect(editorOf(page).locator("p")).toHaveText(lines);
  await expect(editorOf(second).locator("p")).toHaveText(lines);
  await expect.poll(list.saved).toBe(lines.join("\n\n"));
  await expect((await reopened(page)).locator("p")).toHaveText(lines);
});

test("undo takes back what the person typed, and not FES AI's change", async ({ page, setReply, signIn }) => {
  const list = await writeList(page, await signIn(), setReply);
  const done = await list.change([[{ find: "6 gallons", replace: "8 gallons" }]]);
  await clickEndOf(page, "Butter: 4 pounds.");
  await typeUntil(page, done);
  await expect(editorOf(page)).toContainText("8 gallons");

  /* More times than there is anything to undo. */
  for (let times = 0; times < 60; times += 1) await page.keyboard.press("ControlOrMeta+z");
  const lines = ["Eggs: 10 dozen.", "Milk: 8 gallons.", "Butter: 4 pounds."];
  await expect(editorOf(page).locator("p")).toHaveText(lines);
  await expect.poll(list.saved).toBe(lines.join("\n\n"));
  await expect((await reopened(page)).locator("p")).toHaveText(lines);
});

test("typing in a code file keeps a change FES AI makes", async ({ page, setReply, signIn }) => {
  const file = await writeDocument(page, await signIn(), setReply, {
    tool: "createCodeDocument",
    input: { title: "Settings", fileName: "settings.yaml", language: "yaml", content: "milk: 6\nbutter: 4\neggs: 10\n" },
  });
  const editor = page.getByLabel("Code document");
  await expect(editor).toBeEditable();
  const done = await file.change([[{ find: "milk: 6", replace: "# gallons\nmilk: 8" }]]);
  await editor.focus();
  await editor.evaluate((area: HTMLTextAreaElement) => {
    const end = area.value.indexOf("\neggs");
    area.setSelectionRange(end, end);
  });
  const typed = await typeUntil(page, done);

  const text = `# gallons\nmilk: 8\nbutter: 4${typed}\neggs: 10\n`;
  await expect(editor).toHaveValue(text);
  await expect.poll(file.saved).toBe(text);
});
