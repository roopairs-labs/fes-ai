import { api } from "@whirl/backend/convex/_generated/api";
import { getFunctionName } from "convex/server";
import type { Locator, Page } from "@playwright/test";

import type { SharedThreadPayload } from "../lib/thread-transcript";
import { expect, test } from "./support/fixtures";
import { SIGNED_OUT, visitSignedOut } from "./support/signed-out";

/* A link asks before it opens, wherever it is drawn. */

const ADDRESS = "https://shop.example.com/parts?ref=chat";
const DIAGRAM = ["```mermaid", "flowchart LR", "  A[Order] --> B[Ship]", `  click A "${ADDRESS}"`, "```"].join("\n");

test.beforeEach(({ context }) =>
  context.route(ADDRESS, (route) => route.fulfill({ body: "Parts" })),
);

async function expectAsksFirst(page: Page, link: Locator) {
  const dialog = page.getByRole("dialog", { name: "Open external link?" });
  const start = page.url();
  for (const button of ["left", "middle"] as const) {
    await link.click({ button });
    await expect(dialog).toContainText(ADDRESS);
    await expect(dialog.getByRole("button", { name: "Close" })).toBeFocused();
    expect(page.context().pages()).toHaveLength(1);
    expect(page.url()).toBe(start);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  }

  await link.click();
  const opening = page.context().waitForEvent("page");
  await dialog.getByRole("button", { name: "Open link" }).click();
  const opened = await opening;
  await expect(opened).toHaveURL(ADDRESS);
  await opened.close();
  await expect(dialog).toBeHidden();
  expect(page.url()).toBe(start);
}

function shared(content: string): SharedThreadPayload {
  return {
    title: "Fryer parts",
    messages: [
      { id: "1", role: "user", content: "Where do I get parts?", createdAt: 1, artifacts: [], images: [] },
      { id: "2", role: "assistant", content, createdAt: 2, artifacts: [], images: [] },
    ],
    documents: {},
    visualizations: {},
  };
}

/** A signed-out visitor on a site open to everyone, who gets these answers. */
const visit = (page: Page, answers: Record<string, unknown>) =>
  visitSignedOut(page, {
    [getFunctionName(api.membership.access.me)]: { ...SIGNED_OUT, mode: "public" },
    ...answers,
  });

test("on a box in a diagram", async ({ page }) => {
  await visit(page, { [getFunctionName(api.threads.getSharedThread)]: shared(DIAGRAM) });
  await page.goto("/share/diagram");
  await expectAsksFirst(page, page.locator("svg a").filter({ hasText: "Order" }));
});

test("a copy of a box in a diagram leads nowhere", async ({ page }) => {
  await visit(page, { [getFunctionName(api.threads.getSharedThread)]: shared(DIAGRAM) });
  await page.goto("/share/diagram");
  await page.locator("svg a").filter({ hasText: "Order" }).evaluate((link) => {
    link.id = "order";
    const copy = document.createElementNS("http://www.w3.org/2000/svg", "use");
    copy.setAttribute("href", "#order");
    link.after(copy);
  });
  const asked = page.waitForRequest(ADDRESS, { timeout: 2000 }).then(() => true, () => false);
  await page.locator("svg use").click();
  expect(await asked).toBe(false);
});

test("a diagram in its own tab has its boxes and no links", async ({ page }) => {
  await visit(page, { [getFunctionName(api.threads.getSharedThread)]: shared(DIAGRAM) });
  await page.goto("/share/diagram");
  const opening = page.waitForEvent("popup");
  await page.getByRole("button", { name: "Open diagram in a new tab" }).click();
  const tab = await opening;
  await expect(tab.getByText("Order", { exact: true })).toBeVisible();
  await expect(tab.getByText("Ship", { exact: true })).toBeVisible();
  await expect(tab.locator("a[*|href]")).toHaveCount(0);
});

test("in a document someone shared", async ({ page }) => {
  await visit(page, {
    [getFunctionName(api.documents.getSharedDocument)]: {
      title: "Fryer parts",
      content: `See the [parts list](${ADDRESS}).`,
      format: "markdown",
    },
  });
  await page.goto("/doc/fryer");
  await expectAsksFirst(page, page.getByRole("link", { name: "parts list" }));
});

test("in a document that is open for editing", async ({ page, setReply, signIn }) => {
  const question = "Write up where the fryer parts come from";
  await setReply({
    to: question,
    steps: [
      { tool: "createDocument", input: { title: "Fryer parts", content: `See the [parts list](${ADDRESS}).` } },
      { text: "It's in the document." },
    ],
  });
  await signIn();
  await page.goto("/");
  await page.getByPlaceholder("Ask anything").fill(question);
  await page.getByPlaceholder("Ask anything").press("Enter");
  await expect(page.getByText("It's in the document.")).toBeVisible();
  await page.getByRole("button", { name: "Fryer parts Document Open" }).click();

  // The document opens beside the chat, and over it on a phone.
  const link = page.locator('[contenteditable="true"]').getByRole("link", { name: "parts list" });
  await expectAsksFirst(page, link);
  await page.setViewportSize({ width: 390, height: 844 });
  await expectAsksFirst(page, link);

  // A Ctrl or Cmd click asks too.
  await link.click({ modifiers: ["ControlOrMeta"] });
  const dialog = page.getByRole("dialog", { name: "Open external link?" });
  await expect(dialog).toContainText(ADDRESS);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  // Dragging over its words only selects them.
  const { x, y, width, height } = (await link.boundingBox())!;
  await page.mouse.move(x + 2, y + height / 2);
  await page.mouse.down();
  await page.mouse.move(x + width - 4, y + height / 2, { steps: 4 });
  await page.mouse.up();
  await expect(page.getByRole("button", { name: "Add to chat" })).toBeVisible();
  await expect(dialog).toBeHidden();
});

test("a pasted link stays inside the document", async ({ page, setReply, signIn }) => {
  const question = "Start a list of fryer parts";
  await setReply({
    to: question,
    steps: [
      { tool: "createDocument", input: { title: "Fryer parts", content: "Parts we need:" } },
      { text: "The list is started." },
    ],
  });
  await signIn();
  await page.goto("/");
  await page.getByPlaceholder("Ask anything").fill(question);
  await page.getByPlaceholder("Ask anything").press("Enter");
  await expect(page.getByText("The list is started.")).toBeVisible();
  await page.getByRole("button", { name: "Fryer parts Document Open" }).click();

  const text = page.locator('[contenteditable="true"]').filter({ hasText: "Parts we need:" });
  await text.click();
  await text.evaluate((element, address) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/html", `<a class="fixed inset-0 z-50" href="${address}">parts list</a>`);
    element.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  }, ADDRESS);
  await expect(text.getByRole("link", { name: "parts list" })).toBeVisible();

  // Its buttons are still there to press.
  await page.getByRole("button", { name: "Close document" }).click();
  await expect(text).toBeHidden();
});
