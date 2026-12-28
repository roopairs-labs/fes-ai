import type { Page } from "@playwright/test";
import { api } from "@whirl/backend/convex/_generated/api";

import { interceptConvex } from "../support/convex-traffic";
import { expect, test as base } from "../support/fixtures";
import type { Step } from "../support/model";

const COOLER = "Warm walk-in cooler";
const ICE = "Noisy ice machine";
const REPAIR = "Cooler repair nearby";
const ANSWER = "Check the coil first.";
const UNDO_WINDOW_MS = 20_000;
const PHONE = { width: 390, height: 844 };

const messageBox = (page: Page) => page.getByPlaceholder("Ask anything");
const chat = (page: Page, title: string) => page.getByRole("button", { name: title, exact: true });
const toasts = (page: Page) => page.getByRole("region", { name: "Notifications" });
const toast = (page: Page, title: string) => toasts(page).getByRole("group", { name: `Deleted "${title}"` });
const undo = (page: Page, title: string) => toast(page, title).getByRole("button", { name: "Undo" });

const test = base.extend<{
  /** The chats this page has removed for good, by id. */
  removed: () => string[];
  /** Starts a chat and answers its id. */
  startChat: (title: string, ...steps: Step[]) => Promise<string>;
}>({
  removed: async ({ page }, provide) => {
    const convex = await interceptConvex(page);
    await provide(() => convex.sent(api.threads.deleteThread).map(({ threadId }) => threadId));
  },
  /* `removed` has to be there before the page loads. */
  startChat: async ({ page, removed: _removed, setReply, signIn }, provide) => {
    await signIn();
    await page.goto("/");
    await provide(async (title, ...steps) => {
      await setReply({ to: title, title, steps: [...steps, { text: ANSWER }] });
      await page.getByRole("button", { name: "New", exact: true }).click();
      await messageBox(page).fill(title);
      await page.getByRole("button", { name: "Send message" }).click();
      await expect(page.getByText(ANSWER)).toBeVisible();
      await expect(chat(page, title)).toBeVisible();
      return page.url().split("/thread/")[1]!;
    });
  },
});

async function deleteChat(page: Page, title: string) {
  await page.getByRole("button", { name: `Actions for ${title}` }).press("Enter");
  await page.getByRole("menuitem", { name: "Delete" }).press("Enter");
  await expect(chat(page, title)).toBeHidden();
  /* The menu hands the focus back as it closes. */
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(undo(page, title)).toBeVisible();
}

test("a toast is announced in a region that was there first, even behind an open dialog", async ({ page, startChat }) => {
  await startChat(ICE);
  await expect(toasts(page)).toBeEmpty();
  await expect(toasts(page)).toHaveAttribute("aria-live", "polite");
  const region = await toasts(page).elementHandle();
  await deleteChat(page, ICE);
  expect(await toasts(page).evaluate((node, before) => node === before, region)).toBe(true);

  await page.getByRole("button", { name: "Search" }).press("Enter");
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(undo(page, ICE)).toBeVisible();
});

/* Orca stays silent on a message that matches the last one it read. */
test("the same message twice in a row looks the same and is not the same text", async ({ page, signIn }) => {
  await signIn();
  await page.goto("/");
  await messageBox(page).fill("😀".repeat(250_001));
  await messageBox(page).press("Enter");
  await messageBox(page).press("Enter");
  const messages = toasts(page).getByRole("group");
  await expect(messages).toHaveCount(2);
  const [first, second] = await messages.evaluateAll((all) => all.map((one) => one.textContent ?? ""));
  expect(second).not.toBe(first);
  expect(second.trim()).toBe(first.trim());
});

/* Safari doesn't focus a button when it is clicked, and dispatchEvent doesn't
   either. */
test("a click on Undo that moves no focus leaves it in the message box", async ({ page, startChat }) => {
  await startChat(ICE);
  await deleteChat(page, ICE);
  await messageBox(page).focus();
  await undo(page, ICE).dispatchEvent("click");
  await expect(chat(page, ICE)).toBeVisible();
  await expect(messageBox(page)).toBeFocused();
});

/* In these four the clock runs as usual until the test moves it. From then on
   the browser's own animations are late by as much, so only look at what has
   none. */

test("F6 goes to the newest toast and back, and Undo keeps only its own chat", async ({ page, removed, startChat }) => {
  await startChat(COOLER);
  const ice = await startChat(ICE);
  await page.clock.install();
  await deleteChat(page, COOLER);
  await deleteChat(page, ICE);
  await messageBox(page).focus();
  await page.keyboard.press("F6");
  await expect(undo(page, ICE)).toBeFocused();
  await page.keyboard.press("F6");
  await expect(messageBox(page)).toBeFocused();

  await page.keyboard.press("F6");
  await page.keyboard.press("Shift+Tab");
  await expect(undo(page, COOLER)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(chat(page, COOLER)).toBeVisible();
  await expect(messageBox(page)).toBeFocused();

  await page.clock.runFor(UNDO_WINDOW_MS);
  await expect.poll(removed).toEqual([ice]);
  await expect(chat(page, COOLER)).toBeVisible();
});

for (const { who, rest, leave } of [
  {
    who: "keyboard focus",
    rest: (page: Page) => page.keyboard.press("F6"),
    leave: (page: Page) => page.keyboard.press("F6"),
  },
  {
    who: "the pointer",
    rest: (page: Page) => undo(page, ICE).hover(),
    leave: (page: Page) => page.mouse.move(0, 0),
  },
]) {
  test(`a delete waits while ${who} is on Undo, then goes through`, async ({ page, removed, startChat }) => {
    const ice = await startChat(ICE);
    await page.clock.install();
    await deleteChat(page, ICE);
    await rest(page);
    await page.clock.runFor(UNDO_WINDOW_MS);
    await expect(undo(page, ICE)).not.toHaveAttribute("inert");
    expect(removed()).toEqual([]);
    await leave(page);
    await page.clock.runFor(UNDO_WINDOW_MS);
    await expect.poll(removed).toEqual([ice]);

    await page.keyboard.press("F6");
    await expect(toasts(page).locator(":focus")).toHaveCount(0);
  });
}

test.describe("on a touch screen", () => {
  test.use({ hasTouch: true });

  test("a delete goes through after a tap on its toast", async ({ page, removed, startChat }) => {
    const ice = await startChat(ICE);
    await page.clock.install();
    await deleteChat(page, ICE);
    await toast(page, ICE).getByText("Deleted").tap();
    await page.clock.runFor(UNDO_WINDOW_MS);
    await expect.poll(removed).toEqual([ice]);
  });
});

for (const { on, size, clear } of [
  { on: "a computer", size: { width: 1280, height: 800 }, clear: ["Choose model", "Send message"] },
  { on: "a phone", size: PHONE, clear: ["Choose model", "More sections"] },
]) {
  test(`on ${on}, a toast keeps off the buttons at the bottom of a chat`, async ({ page, startChat }) => {
    await startChat(ICE);
    await startChat(COOLER);
    await deleteChat(page, ICE);
    await page.setViewportSize(size);
    /* Until something is typed, Send is a microphone, or off in a browser that can't record. */
    await messageBox(page).fill("Hi");
    await expect(undo(page, ICE)).toBeInViewport();
    /* The toast stays for 20 seconds. Given longer than that, a click it
       blocks would go through once it has left. */
    for (const name of clear) {
      await page.getByRole("button", { name }).click({ trial: true, timeout: 5_000 });
    }
  });
}

for (const { how, press } of [
  { how: "a tap", press: (page: Page) => undo(page, ICE).click() },
  {
    how: "F6 and Enter",
    press: async (page: Page) => {
      await page.keyboard.press("F6");
      await page.keyboard.press("Enter");
    },
  },
]) {
  test(`over a document that fills a phone's screen, ${how} undoes and leaves focus in the document`, async ({ page, startChat }) => {
    await startChat(ICE);
    await startChat(REPAIR, { tool: "search_companies", input: { near: { zip: "94539" } } });
    await page.getByRole("button", { name: /^Open profile/ }).first().click();
    await deleteChat(page, ICE);
    await page.setViewportSize(PHONE);
    const company = page.getByRole("dialog");
    await expect(company.locator(":focus")).toHaveCount(1);
    await press(page);
    await expect(toast(page, ICE)).toBeHidden();
    await expect(company.locator(":focus")).toHaveCount(1);
  });
}
