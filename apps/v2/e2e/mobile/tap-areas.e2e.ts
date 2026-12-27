import type { Locator, Page } from "@playwright/test";

import { expect, test } from "../support/fixtures";

test.use({ viewport: { width: 375, height: 667 }, isMobile: true, hasTouch: true });

async function ask(page: Page, question: string) {
  await page.goto("/");
  await page.getByPlaceholder("Ask anything").fill(question);
  await page.getByRole("button", { name: "Send message" }).tap();
}

/** Taps beside the middle of a small control. Playwright scrolls to it, waits
 *  until it stops moving, and fails if anything else is under that point. */
async function tapNear(control: Locator, away: { x?: number; y?: number }, options?: { trial: boolean }) {
  const { width, height } = (await control.boundingBox())!;
  const position = { x: width / 2 + (away.x ?? 0), y: height / 2 + (away.y ?? 0) };
  await control.tap({ position, ...options });
}

test("a tap just beside a chat's menu button opens its menu, not the chat", async ({ page, setReply, signIn }) => {
  const question = "Why does the ice machine drip?";
  await setReply({ to: question, title: "Dripping ice machine", steps: [{ text: "Check the drain line." }] });
  await signIn();
  await ask(page, question);
  await expect(page.getByText("Check the drain line.")).toBeVisible();

  await page.goto("/history");
  const dots = page.getByRole("button", { name: "Actions for Dripping ice machine" });
  const rename = page.getByRole("menuitem", { name: "Rename" });
  for (const away of [{ y: -15 }, { y: 15 }, { x: -15 }, { x: 15 }]) {
    await tapNear(dots, away);
    await expect(rename).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(rename).toBeHidden();
  }
  await expect(page).toHaveURL("/history");
});

test("a tap just above a switch flips it", async ({ page, signIn }) => {
  await signIn();
  await page.goto("/settings");
  const suggestions = page.getByRole("switch", { name: "Home suggestions" });
  await expect(suggestions).toBeChecked();
  await tapNear(suggestions, { y: -18 });
  await expect(suggestions).not.toBeChecked();
});

test("a tap just above or below a company's phone number calls it", async ({ page, setReply, signIn }) => {
  const question = "Tell me about the company that fixes our fryers.";
  await setReply({
    to: question,
    steps: [
      { tool: "get_company", input: { slug: "united-service-technologies-inc" } },
      { text: "Here is their profile." },
    ],
  });
  await signIn();
  await ask(page, question);
  await expect(page.getByText("Here is their profile.")).toBeVisible();
  await page.getByRole("button", { name: "United Service Technologies, Inc", exact: true }).tap();

  const phone = page.getByRole("link", { name: "(714) 630-3569" });
  await expect(phone).toHaveAttribute("href", "tel:7146303569");
  for (const away of [{ y: -16 }, { y: 16 }]) await tapNear(phone, away, { trial: true });
});
