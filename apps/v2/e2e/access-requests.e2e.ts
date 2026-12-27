import type { BrowserContext, Locator } from "@playwright/test";

import { PERSON_COOKIE, personCookie } from "./support/clerk-browser";
import { expect, test } from "./support/fixtures";
import { PLATFORM_ADMIN_ID } from "./support/people";
import { baseURL } from "./support/server";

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

/** Our own staff, in the same browser from here on. */
const becomeStaff = (context: BrowserContext) => {
  const staff = { id: PLATFORM_ADMIN_ID, firstName: "Pat", lastName: "Lee", email: "pat@example.com", workspaceId: null };
  return context.addCookies([{ name: PERSON_COOKIE, value: personCookie(staff), url: baseURL }]);
};

test("someone waiting is offered their invite once our staff approve, and joins with one press", async ({
  browser,
  page,
  signIn,
}) => {
  const { email } = await signIn({ seat: "none", firstName: "Dana", lastName: "Ortiz" });
  await page.goto("/");
  const form = page.getByRole("form", { name: "Request access" });
  await form.getByLabel("Company").fill("Dana's Diner");
  await form.getByRole("button", { name: "Request access" }).click();
  await expect(page.getByRole("heading", { name: "Request received" })).toBeVisible();

  const office = await browser.newContext({ baseURL });
  await becomeStaff(office);
  const team = await office.newPage();
  await team.goto("/team");
  const card = team.locator(`[data-request="${email}"]`);
  const row = team.getByRole("listitem").filter({ hasText: email });
  await card.getByRole("button", { name: "Approve as owner" }).click();
  await expect(card).toBeHidden();
  await expect(row).toContainText("Dana's Diner");
  // Nothing was emailed, so it says how the link gets there instead.
  await expect(row).toContainText("Email isn't set up, so send them the link.");
  await expect(row.getByRole("button", { name: "Copy link" })).toBeVisible();

  await expect(page.getByRole("heading", { name: "Join Dana's Diner" })).toBeVisible();
  await row.getByRole("button", { name: `Cancel the invite for ${email}` }).click();
  await expect(row).toBeHidden();
  await expect(page.getByRole("heading", { name: "Request received" })).toBeVisible();

  await card.getByRole("button", { name: "Approve as owner" }).click();
  await page.getByRole("button", { name: "Join Dana's Diner" }).click();
  await expect(page.getByPlaceholder("Ask anything").first()).toBeVisible();
  await expect(row).toBeHidden();
  await office.close();
});

test("an address reads as it's written, next to a name in any alphabet", async ({ context, page, signIn }) => {
  const { email } = await signIn({ seat: "none", firstName: "24dana", lastName: "Ortiz" });
  await page.goto("/");
  const form = page.getByRole("form", { name: "Request access" });
  await form.getByLabel("Name").fill("דנה אורטיז");
  await form.getByRole("button", { name: "Request access" }).click();
  await expect(page.getByRole("heading", { name: "Request received" })).toBeVisible();

  await becomeStaff(context);
  await page.goto("/team");
  const card = page.locator(`[data-request="${email}"]`);
  await expect(card).toBeVisible();
  expect(await asDrawn(card)).toContain(email);
});
