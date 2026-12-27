import type { BrowserContext, Locator, Page } from "@playwright/test";

import { PERSON_COOKIE, personCookie } from "./support/clerk-browser";
import { expect, test } from "./support/fixtures";
import { PLATFORM_ADMIN_ID, type Person } from "./support/people";
import { baseURL } from "./support/server";

/** Asks for access as whoever is signed in. */
async function ask(page: Page, fields: Record<string, string>) {
  await page.goto("/");
  const form = page.getByRole("form", { name: "Request access" });
  for (const [label, value] of Object.entries(fields)) await form.getByLabel(label).fill(value);
  await form.getByRole("button", { name: "Request access" }).click();
  await expect(page.getByRole("heading", { name: "Request received" })).toBeVisible();
}

/** Opens the requests as one of our own staff. */
async function openRequests(page: Page, context: BrowserContext) {
  const staff = { id: PLATFORM_ADMIN_ID, firstName: "Pat", lastName: "Lee", email: "pat@example.com", workspaceId: null };
  await context.addCookies([{ name: PERSON_COOKIE, value: personCookie(staff), url: baseURL }]);
  await page.goto("/team");
}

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

test("an address reads as it's written, next to a name in any alphabet", async ({ context, page, signIn }) => {
  const { email } = await signIn({ seat: "none", firstName: "24dana", lastName: "Ortiz" });
  await ask(page, { Name: "דנה אורטיז" });
  await openRequests(page, context);
  const card = page.locator(`[data-request="${email}"]`);
  await expect(card).toBeVisible();
  expect(await asDrawn(card)).toContain(email);
});

test("deciding by keyboard moves on to the next request, named for the person", async ({ context, page, signIn }) => {
  const bea = await signIn({ seat: "none", firstName: "Bea", lastName: "Kim" });
  await ask(page, { Company: "Bea Foods" });
  const dee = await signIn({ seat: "none", firstName: "Dee", lastName: "Cruz" });
  await ask(page, { Company: "Dee Foods" });
  await openRequests(page, context);
  const from = ({ firstName, lastName, email }: Person) =>
    page.getByRole("group", { name: `${firstName} ${lastName} ${email}`, exact: true });

  await from(dee).getByRole("button", { name: "Deny" }).press("Enter");
  await expect(from(dee)).toHaveCount(0);
  /* People from other tests can be waiting too, so the next one is anybody. */
  const here = page.locator(":focus");
  await expect(here).toHaveRole("group");
  await expect(here).toHaveAccessibleName(/@example\.com$/);

  await from(bea).getByRole("button", { name: "Approve as owner" }).press("Enter");
  await expect(from(bea)).toHaveCount(0);
  await expect(here).toHaveText(/@example\.com|No requests waiting\./);
});
