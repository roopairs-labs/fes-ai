import type { Page } from "@playwright/test";
import { api } from "@whirl/backend/convex/_generated/api";

import { interceptConvex } from "../support/convex-traffic";
import { expect, test } from "../support/fixtures";
import type { Reply } from "../support/model";

/* A document that can't be read, or whose changes can't be saved, never costs
   anyone what they typed in it. */

const DOCUMENT = api.documents.getDocument;
const SAVE = api.documents.updateDocumentContent;
const PAGE = api.html.getHtmlArtifact;
const AGENTS = api.agents.listAgents;
const TITLE = "Freezer write-up";
const UNSAVED = "Your last changes aren't saved.";

const editorOf = (page: Page) => page.locator('.ProseMirror[contenteditable="true"]');
const documentCard = (page: Page) => page.getByRole("button", { name: new RegExp(`${TITLE}.*Open`) });
const closeButton = (page: Page) => page.getByRole("button", { name: "Close document" });
const tryAgain = (page: Page) => page.getByRole("button", { name: "Try again" });

/** Has FES AI write a document, and opens it. */
async function openDocument(page: Page, setReply: (reply: Reply) => Promise<void>, who: string) {
  const question = `Write up the freezer ${who}`;
  await setReply({
    to: question,
    steps: [{ tool: "createDocument", input: { title: TITLE, content: "Fan is loud." } }, { text: "It is written up." }],
  });
  await page.goto("/");
  await page.getByPlaceholder("Ask anything").fill(question);
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByText("It is written up.")).toBeAttached();
  /* It opens by itself only if the page saw it being written. */
  if (!(await closeButton(page).isVisible())) await documentCard(page).click();
  await expect(editorOf(page)).toBeVisible();
}

/** Types at the end of the document. The editor moves its own caret just after
 *  it first gets the focus, so it is focused first. */
async function type(page: Page, text: string) {
  await editorOf(page).focus();
  await page.waitForTimeout(100);
  await editorOf(page).getByText("Fan is loud.").click();
  await page.keyboard.press("End");
  await page.waitForTimeout(100);
  await page.keyboard.type(text, { delay: 45 });
}

for (const [size, device] of Object.entries({
  "on a computer": { viewport: { width: 1280, height: 800 } },
  "on a phone": { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
})) {
  test.describe(size, () => {
    test.use(device);

    test("what was typed stays while the document can't be read or saved, also after closing it", async ({
      page,
      setReply,
      signIn,
    }) => {
      const convex = await interceptConvex(page);
      await openDocument(page, setReply, (await signIn()).id);
      convex.fail(DOCUMENT);
      convex.fail(SAVE);
      /* Asks for everything again, so the read fails too. */
      await convex.disconnect();
      await type(page, " Belt ordered.");
      const text = editorOf(page).getByText("Fan is loud. Belt ordered.");
      await expect(page.getByText(UNSAVED)).toBeVisible();
      await expect(text).toBeVisible();

      await closeButton(page).click();
      await expect(page.getByText("Couldn't save your last changes. Open the document again to keep them.")).toBeVisible();
      await documentCard(page).click();
      await expect(page.getByText("This document couldn't load.")).toBeVisible();

      convex.heal(DOCUMENT);
      await tryAgain(page).click();
      await expect(text).toBeVisible();
      await expect(page.getByText(UNSAVED)).toBeVisible();

      /* Another width draws the panel anew. */
      const size = page.viewportSize()!;
      await page.setViewportSize({ width: size.width > 800 ? 390 : 1280, height: size.height });
      await expect(text).toBeVisible();
      await page.setViewportSize(size);
      await expect(text).toBeVisible();
      /* The new editor tries the save again by itself, shortly after it opens. */
      await page.waitForTimeout(1500);
      await expect(page.getByText(UNSAVED)).toBeVisible();

      convex.heal(SAVE);
      await tryAgain(page).click();
      await expect(page.getByText(UNSAVED)).toHaveCount(0);
      await page.reload();
      await documentCard(page).click();
      await expect(text).toBeVisible();
    });
  });
}

test("what was typed is called unsaved, and the browser asks before the page goes, until the server has it", async ({
  page,
  setReply,
  signIn,
}) => {
  const convex = await interceptConvex(page);
  const questions: string[] = [];
  page.on("dialog", async (dialog) => {
    questions.push(dialog.type());
    await dialog.dismiss();
  });
  /** Tries to load the page again. The browser asks, and the answer is to stay. */
  const staysOnReload = async () => {
    const before = questions.length;
    await page.evaluate(() => void setTimeout(() => window.location.reload()));
    await expect.poll(() => questions.slice(before)).toEqual(["beforeunload"]);
  };
  const text = editorOf(page).getByText("Fan is loud. Belt ordered.");
  await openDocument(page, setReply, (await signIn()).id);
  convex.fail(SAVE);
  await type(page, " Belt ordered.");
  await expect(page.getByText(UNSAVED)).toBeVisible();
  await staysOnReload();

  await closeButton(page).click();
  await expect(page.getByText("Couldn't save your last changes. Open the document again to keep them.")).toBeVisible();
  await staysOnReload();
  await documentCard(page).click();
  await expect(text).toBeVisible();
  await expect(page.getByText(UNSAVED)).toBeVisible();

  convex.heal(SAVE);
  convex.hold(SAVE);
  await tryAgain(page).click();
  await expect.poll(() => convex.isHeld(SAVE)).toBe(true);
  await expect(page.getByRole("button", { name: "Saving…" })).toBeVisible();
  await expect(page.getByText(UNSAVED)).toBeVisible();
  await staysOnReload();

  convex.release(SAVE);
  await expect(page.getByText(UNSAVED)).toHaveCount(0);
  const before = questions.length;
  await page.reload();
  await documentCard(page).click();
  await expect(text).toBeVisible();
  expect(questions).toHaveLength(before);
});

test("a document that can't be read again stays open, and says that newer changes don't show", async ({
  page,
  setReply,
  signIn,
}) => {
  const convex = await interceptConvex(page);
  await openDocument(page, setReply, (await signIn()).id);
  convex.fail(DOCUMENT);
  await convex.disconnect();
  await expect(page.getByText("Changes made somewhere else can't show here right now.")).toBeVisible();
  await type(page, " Belt ordered.");

  convex.heal(DOCUMENT);
  await tryAgain(page).click();
  await expect(tryAgain(page)).toHaveCount(0);
  await expect(editorOf(page).getByText("Fan is loud. Belt ordered.")).toBeVisible();
});

test("a page FES AI made stays open when it can't be read again, and says so when it can't be opened", async ({
  page,
  setReply,
  signIn,
}) => {
  const convex = await interceptConvex(page);
  const question = `Make a cleaning page ${(await signIn()).id}`;
  await setReply({
    to: question,
    steps: [
      { tool: "createHtmlPage", input: { title: "Cleaning plan", html: "<h1>Clean the coils</h1>" } },
      { text: "Here is the page." },
    ],
  });
  await page.goto("/");
  await page.getByPlaceholder("Ask anything").fill(question);
  await page.getByPlaceholder("Ask anything").press("Enter");
  const card = page.getByRole("button", { name: /Cleaning plan.*Open/ });
  const made = page.frameLocator("aside iframe").getByText("Clean the coils");
  await expect(page.getByText("Here is the page.")).toBeVisible();
  if (!(await page.getByRole("button", { name: "Close page" }).isVisible())) await card.click();
  await expect(made).toBeVisible();

  convex.fail(PAGE);
  /* This one says so on the screen, and is asked for again with the page. */
  convex.fail(AGENTS);
  await convex.disconnect();
  await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
  await expect(made).toBeVisible();
  convex.heal(AGENTS);

  await page.reload();
  await expect(page.getByText("This page couldn't load.")).toBeVisible();
  convex.heal(PAGE);
  await tryAgain(page).click();
  await card.click();
  await expect(made).toBeVisible();
});
