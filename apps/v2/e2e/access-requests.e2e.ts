import type { Locator } from "@playwright/test";

import { expect, test } from "./support/fixtures";

/** An element's letters from left to right, line by line, the way the eye
 *  reads them. */
const asDrawn = (element: Locator) =>
  element.evaluate((node) => {
    const letters: { letter: string; left: number; top: number }[] = [];
    const texts = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    while (texts.nextNode()) {
      const text = texts.currentNode as Text;
      for (let at = 0; at < text.length; at += 1) {
        const range = document.createRange();
        range.setStart(text, at);
        range.setEnd(text, at + 1);
        const { left, top, width } = range.getBoundingClientRect();
        if (width > 0) letters.push({ letter: text.data[at]!, left, top: Math.round(top) });
      }
    }
    return letters
      .sort((a, b) => a.top - b.top || a.left - b.left)
      .map(({ letter }) => letter)
      .join("");
  });

test("an address reads as it's written, next to a name in any alphabet", async ({ page, signIn }) => {
  const { email } = await signIn({ seat: "none", firstName: "24dana", lastName: "Ortiz" });
  await page.goto("/");
  const form = page.getByRole("form", { name: "Request access" });
  await form.getByLabel("Name").fill("דנה אורטיז");
  await form.getByRole("button", { name: "Request access" }).click();
  await expect(page.getByRole("heading", { name: "Request received" })).toBeVisible();

  await signIn({ seat: "platform-admin" });
  await page.goto("/settings/access-requests");
  const card = page.locator(`[data-request="${email}"]`);
  await expect(card).toBeVisible();
  expect(await asDrawn(card)).toContain(email);
});
