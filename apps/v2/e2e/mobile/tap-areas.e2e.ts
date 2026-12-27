import type { Locator, Page } from "@playwright/test";

import { expect, test } from "../support/fixtures";

test.use({ viewport: { width: 375, height: 667 }, isMobile: true, hasTouch: true });

async function ask(page: Page, question: string) {
  await page.goto("/");
  await page.getByPlaceholder("Ask anything").fill(question);
  await page.getByRole("button", { name: "Send message" }).tap();
}

/** Where a tap lands when it misses the middle of a small control. */
async function near(control: Locator, away: { x?: number; y?: number }) {
  const { x, y, width, height } = (await control.boundingBox())!;
  return { x: x + width / 2 + (away.x ?? 0), y: y + height / 2 + (away.y ?? 0) };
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
  await expect(dots).toBeVisible();
  for (const away of [{ y: -15 }, { y: 15 }, { x: -15 }, { x: 15 }]) {
    const { x, y } = await near(dots, away);
    await page.touchscreen.tap(x, y);
    await expect(rename).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(rename).toBeHidden();
  }
  await expect(page).toHaveURL("/history");
});

test("a tap just above a switch flips it", async ({ page, signIn }) => {
  await signIn();
  await page.goto("/settings/personalization");
  const suggestions = page.getByRole("switch", { name: "Home suggestions" });
  await expect(suggestions).toBeChecked();
  const { x, y } = await near(suggestions, { y: -18 });
  await page.touchscreen.tap(x, y);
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
  await page.getByRole("button", { name: /United Service Technologies/ }).tap();

  const phone = page.getByRole("link", { name: /^\(\d{3}\) \d{3}-\d{4}$/ }).first();
  await phone.scrollIntoViewIfNeeded();
  for (const away of [{ y: -16 }, { y: 16 }]) {
    const link = await page.evaluate(
      ({ x, y }) => document.elementFromPoint(x, y)?.closest("a")?.getAttribute("href"),
      await near(phone, away),
    );
    expect(link).toMatch(/^tel:/);
  }
});
