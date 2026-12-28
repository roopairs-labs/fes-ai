import type { Page } from "@playwright/test";

import { expect, test } from "./support/fixtures";

const messageBox = (page: Page) => page.getByPlaceholder("Ask anything");
const chatWidth = async (page: Page) => (await page.locator(".chat-transcript").boundingBox())!.width;

/* A map only opens by itself for results that come in while the reply is still
   going, so this one doesn't end right after them. */
const SEARCH = [
  { tool: "nearby", input: { zip: "94539" } },
  { wait: 3_000, text: "Start with the closest one." },
];

async function ask(page: Page, question: string) {
  await page.goto("/");
  await messageBox(page).fill(question);
  await messageBox(page).press("Enter");
}

test("in a narrow window the map covers the chat, and closing it brings the chat back", async ({
  page,
  setReply,
  signIn,
}) => {
  const question = "Which companies fix ice machines near 94539?";
  await setReply({ to: question, steps: SEARCH });
  await signIn();
  await page.setViewportSize({ width: 820, height: 800 });
  await ask(page, question);

  const map = page.getByRole("complementary", { name: "Map" });
  const openMap = page.getByRole("button", { name: "Map", exact: true });
  await expect(openMap).toBeVisible();
  await expect(map).toHaveCount(0);
  const width = await chatWidth(page);

  await openMap.focus();
  await page.keyboard.press("Enter");
  await expect(map).toBeFocused();
  await expect.poll(async () => (await map.boundingBox())!.width).toBe(width);
  await page.keyboard.type("Hello");
  await expect(messageBox(page)).toHaveValue("");

  await page.keyboard.press("Escape");
  await expect(map).toHaveCount(0);
  await expect(openMap).toBeFocused();
  expect(await chatWidth(page)).toBe(width);
});

test("beside the chat, the panel slides in and out with the edge between them", async ({ page, setReply, signIn }) => {
  const question = "Which companies fix griddles near 94539?";
  await setReply({ to: question, steps: SEARCH });
  await signIn();
  await page.setViewportSize({ width: 1280, height: 800 });
  await ask(page, question);
  const map = page.getByRole("complementary", { name: "Map" });
  await expect(map).toBeVisible();
  await expect.poll(async () => (await map.boundingBox())!.width).toBe(420);

  /* Looks at every frame from here on. */
  await page.evaluate(() => {
    const chat = document.querySelector(".chat-transcript")!;
    let most = 0;
    const look = () => {
      const pane = document.querySelector("aside[aria-label='Map'] > div");
      if (pane) most = Math.max(most, chat.getBoundingClientRect().right - pane.getBoundingClientRect().left);
      document.body.dataset.overTheChat = String(Math.round(most));
      requestAnimationFrame(look);
    };
    look();
  });
  await page.getByRole("button", { name: "Close map" }).click();
  await expect(map).toHaveCount(0);
  await page.getByRole("button", { name: "Map", exact: true }).click();
  await expect.poll(async () => (await map.boundingBox())?.width).toBe(420);
  expect(Number(await page.locator("body").getAttribute("data-over-the-chat"))).toBeLessThanOrEqual(1);
});

test("beside a panel dragged as wide as it goes, the chat keeps 360px", async ({ page, setReply, signIn }) => {
  const question = "Which companies fix walk-in coolers near 94539?";
  await setReply({ to: question, steps: SEARCH });
  await signIn();
  await page.setViewportSize({ width: 1280, height: 800 });
  await ask(page, question);

  /* Until the panel has slid in, its edge isn't where the drag would look for it. */
  const map = page.getByRole("complementary", { name: "Map" });
  await expect.poll(async () => (await map.boundingBox())?.width).toBe(420);
  const edge = page.getByRole("button", { name: "Resize panel" });
  const { x, y } = (await edge.boundingBox())!;
  await page.mouse.move(x + 4, y + 300);
  await page.mouse.down();
  await page.mouse.move(100, y + 300, { steps: 5 });
  await page.mouse.up();
  for (const width of [1280, 1100, 1024]) {
    await page.setViewportSize({ width, height: 800 });
    await expect.poll(() => chatWidth(page), `the chat in a ${width}px window`).toBe(360);
  }

  await page.setViewportSize({ width: 900, height: 800 });
  await expect(edge).toHaveCount(0);
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(edge).toBeVisible();
  await expect.poll(() => chatWidth(page)).toBe(360);
});

test("Page Down scrolls a company's profile, beside the chat and over it", async ({ page, setReply, signIn }) => {
  const question = "Which companies fix freezers near 94539?";
  await setReply({ to: question, steps: SEARCH });
  await signIn();
  await page.setViewportSize({ width: 1280, height: 600 });
  await ask(page, question);

  const profile = page.getByRole("complementary", { name: "Company profile" });
  const text = profile.getByRole("tabpanel");
  const scrolled = () => text.evaluate((body) => body.parentElement!.parentElement!.scrollTop);
  const openProfile = page.getByRole("button", { name: /^Open profile for/ }).first();
  /* In the margin beside the text, right of the handle that resizes the panel. */
  const clickOnceOpen = async (width: number) => {
    await expect(text).toBeVisible();
    await expect.poll(async () => (await profile.boundingBox())!.width).toBe(width);
    const { x, y } = (await profile.boundingBox())!;
    await page.mouse.click(x + 12, y + 300);
  };
  await openProfile.click();
  await clickOnceOpen(420);
  await page.keyboard.press("PageDown");
  await expect.poll(scrolled).toBeGreaterThan(0);
  await page.keyboard.press("Escape");
  await expect(profile).toHaveCount(0);

  await page.setViewportSize({ width: 820, height: 600 });
  await openProfile.click();
  await expect(text).toBeVisible();
  await page.keyboard.press("PageDown");
  await expect.poll(scrolled).toBeGreaterThan(0);
  await clickOnceOpen(await chatWidth(page));
  await page.keyboard.press("PageUp");
  await expect.poll(scrolled).toBe(0);
});

test("text added from a document that covers the chat shows in the message box", async ({ page, setReply, signIn }) => {
  const question = "Write an opening checklist for the fryer.";
  const answer = "Here it is.";
  const line = "Check the oil before the doors open.";
  const checklist = { title: "Opening checklist", content: `# Fryer\n\n${line}` };
  await setReply({ to: question, steps: [{ tool: "createDocument", input: checklist }, { text: answer }] });
  await signIn();
  await page.setViewportSize({ width: 820, height: 800 });
  await ask(page, question);
  await expect(page.getByText(answer)).toBeVisible();

  /* It opens by itself while it is being written, unless the reply was done
     before the page heard of it. */
  const sheet = page.getByRole("complementary", { name: "Document" });
  if (!(await sheet.isVisible())) await page.getByRole("button", { name: /Opening checklist/ }).click();
  await sheet.getByText(line).click({ clickCount: 3 });
  await page.getByRole("button", { name: "Add to chat" }).click();

  await expect(sheet).toHaveCount(0);
  await expect(messageBox(page)).toHaveValue(new RegExp(`> ${line}`));
  await expect(messageBox(page)).toBeFocused();
});

test("Search keeps what you type when the panel starts to cover the chat", async ({ page, setReply, signIn }) => {
  const question = "Which companies fix dishwashers near 94539?";
  await setReply({ to: question, steps: SEARCH });
  await signIn();
  await page.setViewportSize({ width: 1280, height: 800 });
  await ask(page, question);
  const edge = page.getByRole("button", { name: "Resize panel" });
  await expect(edge).toBeVisible();

  const search = page.getByRole("dialog", { name: "Search chats" }).getByRole("textbox");
  await page.keyboard.press("ControlOrMeta+k");
  await expect(search).toBeFocused();
  await page.keyboard.type("fry");
  await page.setViewportSize({ width: 820, height: 800 });
  await expect(edge).toHaveCount(0);
  await page.keyboard.type("er");
  await expect(search).toHaveValue("fryer");
});
