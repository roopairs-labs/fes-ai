import type { Locator, Page } from "@playwright/test";

import { expect, test } from "./support/fixtures";
import type { Person } from "./support/people";
import { baseURL, OUTSIDE_URL } from "./support/server";

const REQUESTS = "/settings/access-requests";

/** Asks for access as whoever is signed in. */
async function ask(page: Page, fields: Record<string, string>) {
  await page.goto("/");
  const form = page.getByRole("form", { name: "Request access" });
  for (const [label, value] of Object.entries(fields)) await form.getByLabel(label).fill(value);
  await form.getByRole("button", { name: "Request access" }).click();
  await expect(page.getByRole("heading", { name: "Request received" })).toBeVisible();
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

test("someone waiting is offered their invite once our staff approve, and joins with one press", async ({
  browser,
  page,
  signIn,
}) => {
  await signIn({ seat: "platform-admin" });
  const office = await browser.newContext({ baseURL, storageState: await page.context().storageState() });
  const { email } = await signIn({ seat: "none", firstName: "Dana", lastName: "Ortiz" });
  await ask(page, { Company: "Dana's Diner" });

  const requests = await office.newPage();
  await requests.goto(REQUESTS);
  const card = requests.locator(`[data-request="${email}"]`);
  const row = requests.getByRole("listitem").filter({ hasText: email });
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

test("a request goes away when the person who asked deletes their account", async ({ page, request, signIn }) => {
  const gus = await signIn({ seat: "none", firstName: "Gus", lastName: "Gone" });
  await ask(page, { Company: "Gone Grill" });
  await signIn({ seat: "platform-admin" });
  await page.goto(REQUESTS);
  const card = page.locator(`[data-request="${gus.email}"]`);
  await expect(card).toBeVisible();

  expect(await request.delete(`${OUTSIDE_URL}/people?id=${gus.id}`)).toBeOK();
  await expect(card).toHaveCount(0);
});

test("an address reads as it's written, next to a name in any alphabet", async ({ page, signIn }) => {
  const { email } = await signIn({ seat: "none", firstName: "24dana", lastName: "Ortiz" });
  await ask(page, { Name: "דנה אורטיז" });
  await signIn({ seat: "platform-admin" });
  await page.goto(REQUESTS);
  const card = page.locator(`[data-request="${email}"]`);
  await expect(card).toBeVisible();
  expect(await asDrawn(card)).toContain(email);
});

test("deciding by keyboard moves on to the next request, named for the person", async ({ page, signIn }) => {
  const bea = await signIn({ seat: "none", firstName: "Bea", lastName: "Kim" });
  await ask(page, { Company: "Bea Foods" });
  const dee = await signIn({ seat: "none", firstName: "Dee", lastName: "Cruz" });
  await ask(page, { Company: "Dee Foods" });
  await signIn({ seat: "platform-admin" });
  await page.goto(REQUESTS);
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
