import type { Page } from "@playwright/test";

import { expect, test } from "./support/fixtures";

/* Escape closes what is in front, and the panel beside the chat only when
   nothing is. */

const messageBox = (page: Page) => page.getByPlaceholder("Ask anything");
const panel = (page: Page) => page.getByRole("button", { name: "Close document" });
const line = (page: Page) => page.getByText("Lock the door.", { exact: true });
const downloads = (page: Page) => page.getByRole("menuitem", { name: /\.docx/ });

async function openDocument(page: Page, question: string) {
  await page.goto("/");
  await messageBox(page).fill(question);
  await page.getByRole("button", { name: "Send message" }).click();
  /* It opens by itself when the page is quick enough to see it being written,
     and on a phone the card is then under it. */
  const card = page.getByRole("button", { name: "Closing list Document Open" });
  await expect(panel(page).or(card).first()).toBeVisible();
  if (!(await panel(page).isVisible())) await card.click();
  await expect(panel(page)).toBeVisible();
}

test.beforeEach(async ({ setReply, signIn }, { title, project }) => {
  await setReply({
    to: `${title} ${project.name}`,
    steps: [
      { tool: "createDocument", input: { title: "Closing list", content: "Turn off the hood.\n\nLock the door.\n\n$$a+b$$" } },
      { text: "Your list is ready." },
    ],
  });
  await signIn();
});

test("beside the chat, Escape closes a menu first and the panel after it", async ({ page }, { title, project }) => {
  await openDocument(page, `${title} ${project.name}`);

  await messageBox(page).fill("/");
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(panel(page)).toBeVisible();
  await messageBox(page).fill("");

  await page.getByRole("button", { name: "Download document" }).click();
  await expect(downloads(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(downloads(page)).toHaveCount(0);
  await expect(panel(page)).toBeVisible();

  await page.getByRole("button", { name: "Edit message" }).click();
  await expect(page.getByRole("textbox", { name: "Edit message" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("textbox", { name: "Edit message" })).toHaveCount(0);
  await expect(panel(page)).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(panel(page)).toHaveCount(0);
});

test("with the cursor in the document's text, Escape closes the panel", async ({ page }, { title, project }) => {
  await openDocument(page, `${title} ${project.name}`);
  await line(page).click();
  await expect(page.locator("[contenteditable='true']")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(panel(page)).toHaveCount(0);
});

test("in a formula's box, Escape closes the box first and the panel after it", async ({ page }, { title, project }) => {
  await openDocument(page, `${title} ${project.name}`);
  const formula = page.getByPlaceholder("\\frac{a}{b}");
  await page.locator("[contenteditable='true'] .katex").click();
  await expect(formula).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(formula).toHaveCount(0);
  await expect(panel(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(panel(page)).toHaveCount(0);
});

test("a tip under the pointer doesn't keep the panel open", async ({ page }, { title, project }) => {
  await openDocument(page, `${title} ${project.name}`);
  await page.getByRole("button", { name: "Copy message" }).last().hover();
  await expect(page.locator("[data-slot='tooltip-content']")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(panel(page)).toHaveCount(0);
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("over the chat, Escape closes a menu first and the panel after it", async ({ page }, { title, project }) => {
    await openDocument(page, `${title} ${project.name}`);
    await page.getByRole("button", { name: "Download document" }).click();
    await expect(downloads(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(downloads(page)).toHaveCount(0);
    await expect(panel(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(panel(page)).toHaveCount(0);
  });

  test("after a tap in the document's text, Escape closes the panel", async ({ page }, { title, project }) => {
    await openDocument(page, `${title} ${project.name}`);
    await line(page).tap();
    await expect(page.locator("[contenteditable='true']")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(panel(page)).toHaveCount(0);
  });
});
