import type { Page } from "@playwright/test";

import { expect, test } from "./support/fixtures";

const QUIET = { to: "Is the ice machine fixed?", title: "Ice machine", steps: [{ text: "It is. Nothing left to do." }] };
const FORM = {
  to: "The oven won't heat.",
  title: "Oven won't heat",
  steps: [
    { tool: "askUserQuestion", input: { questions: [{ question: "What color is the pilot flame?", type: "text" }] } },
    { text: "Tell me what you see." },
  ],
};
/* Starts once you have left, and is still going when the test ends. */
const BUSY = {
  to: "Who repairs walk-in coolers near 94539?",
  title: "Walk-in cooler repair",
  steps: [
    { wait: 1_500, tool: "search_companies", input: { zip: "94539" } },
    { wait: 60_000, text: "Bay Master Appliance Services is the closest of these." },
  ],
};

const chat = (page: Page, title: string) => page.getByRole("button", { name: title, exact: true });
const form = (page: Page) => page.getByPlaceholder("Type your answer");

async function ask(page: Page, question: string) {
  await page.goto("/");
  await page.getByPlaceholder("Ask anything").fill(question);
  await page.getByPlaceholder("Ask anything").press("Enter");
}

/** The chat you leave fades out, and stays on the page until that is done.
 *  Holds it there. The function it returns lets it go. */
async function holdFades(page: Page) {
  await expect(page.locator(".chat-transcript > :last-child")).toHaveCSS("opacity", "1");
  await page.evaluate(() => {
    const { animate } = Element.prototype;
    Element.prototype.animate = function (...args) {
      const animation = animate.apply(this, args);
      if (this.parentElement?.matches(".chat-transcript")) animation.playbackRate = 0.001;
      return animation;
    };
  });
  return () =>
    page.evaluate(() => {
      const chats = document.querySelectorAll(".chat-transcript > *");
      for (const fade of [...chats].flatMap((chat) => chat.getAnimations())) fade.finish();
    });
}

/** Asks something, opens another chat before the reply has started, and waits
 *  until it has started and that first chat is gone from the page. */
async function leaveBusyChatFor(page: Page, title: string) {
  await ask(page, BUSY.to);
  await expect(page).toHaveURL(/\/thread\//);
  const letGo = await holdFades(page);
  await chat(page, title).click();
  await expect(page.getByText("Cal West Service Inc")).toBeVisible();
  await letGo();
  await expect(page.getByText(BUSY.to)).toBeHidden();
}

test.beforeEach(async ({ setReply, signIn }) => {
  for (const reply of [QUIET, FORM, BUSY]) await setReply(reply);
  await signIn();
});

test("the chat you open doesn't get the Stop button of the one you left", async ({ page }) => {
  await ask(page, QUIET.to);
  await expect(page.getByText("Nothing left to do.")).toBeVisible();

  await leaveBusyChatFor(page, QUIET.title);
  await expect(page.getByText("Nothing left to do.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Stop generating" })).toBeHidden();
});

test("the chat you open keeps its question form", async ({ page }) => {
  await ask(page, FORM.to);
  await expect(form(page)).toBeVisible();

  await leaveBusyChatFor(page, FORM.title);
  await expect(form(page)).toBeVisible();
});

test("a chat you go straight back to has its question form again", async ({ page }) => {
  await ask(page, QUIET.to);
  await expect(page.getByText("Nothing left to do.")).toBeVisible();
  await ask(page, FORM.to);
  await expect(form(page)).toBeVisible();

  await holdFades(page);
  await chat(page, QUIET.title).click();
  await expect(form(page)).toBeHidden();
  await chat(page, FORM.title).click();
  await expect(form(page)).toBeVisible();
});

test("a map from the chat you left doesn't open beside the next one", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await ask(page, QUIET.to);
  await expect(page.getByText("Nothing left to do.")).toBeVisible();

  await leaveBusyChatFor(page, QUIET.title);
  await expect(page.getByText("Nothing left to do.")).toBeVisible();
  const map = page.getByRole("complementary", { name: "Map" });
  await expect(map).toHaveCount(0);

  await chat(page, BUSY.title).click();
  await expect(map).toBeVisible();
});

test("back before the chat you left is gone, its map still opens", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await ask(page, QUIET.to);
  await expect(page.getByText("Nothing left to do.")).toBeVisible();

  await ask(page, BUSY.to);
  await expect(page).toHaveURL(/\/thread\//);
  const leaving = page.locator(".chat-transcript > *").filter({ hasText: BUSY.to });
  await expect(leaving).toBeVisible();
  const letGo = await holdFades(page);
  await leaving.evaluate((element) => element.setAttribute("data-left", ""));
  const map = page.getByRole("complementary", { name: "Map" });

  await chat(page, QUIET.title).click();
  await expect(page.getByText("Cal West Service Inc")).toBeVisible();
  await expect(map).toHaveCount(0);

  await chat(page, BUSY.title).click();
  await expect(leaving).toHaveAttribute("data-left", "");
  await expect(map).toBeVisible();
  await letGo();
});
