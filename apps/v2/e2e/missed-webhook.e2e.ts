import type { BrowserContext } from "@playwright/test";

import { expect } from "./support/fixtures";
import { test } from "./support/invites";
import type { Person } from "./support/people";
import { baseURL, OUTSIDE_URL } from "./support/server";

/* Clerk has their account, but its webhook about them never reached us. */

const LOST = { seat: "none", unannounced: true, firstName: "Dana", lastName: "Ortiz" } as const;

/** Signs them in on our web server too, with the cookies Clerk sets. Only the
 *  route that asks Clerk for a new message needs those. */
async function signInOnServer(context: BrowserContext, { id }: Person) {
  const token = await (await context.request.get(`${OUTSIDE_URL}/token?user=${id}`)).text();
  const cookies = { __session: token, __client_uat: String(Math.floor(Date.now() / 1000) - 60) };
  await context.addCookies(Object.entries(cookies).map(([name, value]) => ({ name, value, url: baseURL })));
}

test("on an invite they wait a moment, accept and are in", async ({ context, ownerPage, page, signIn }) => {
  const dana = await signIn(LOST);
  await signInOnServer(context, dana);
  const form = ownerPage.getByRole("form", { name: "Invite someone" });
  await form.getByRole("textbox", { name: "Email" }).fill(dana.email);
  await form.getByRole("button", { name: "Create invite link" }).click();
  await page.goto(await ownerPage.getByRole("textbox", { name: "Invite link" }).inputValue());

  await expect(page.getByRole("button", { name: "Accept invite" })).toBeDisabled();
  await page.getByRole("button", { name: "Accept invite", disabled: false }).click();
  await expect(page.getByPlaceholder("Ask anything")).toBeVisible();
});

test("without an invite they wait a moment and can ask for access", async ({ context, page, signIn }) => {
  await signInOnServer(context, await signIn(LOST));
  await page.goto("/");
  await page.getByRole("button", { name: "Request access" }).click();
  await expect(page.getByRole("heading", { name: "Request received" })).toBeVisible();
});

test("when our server can't ask Clerk, their request says what to do", async ({ page, signIn }) => {
  await signIn(LOST);
  await page.goto("/");
  await page.getByRole("button", { name: "Request access" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "We're still confirming your email." })).toHaveText(
    "We're still confirming your email. Wait a few minutes, then try again.",
  );
});
