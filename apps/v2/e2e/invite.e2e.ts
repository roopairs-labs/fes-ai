import type { Page } from "@playwright/test";

import { expect, test } from "./support/fixtures";

/** Signs in as the owner of a new workspace, Rivera Restaurants, and invites
 *  someone there as an admin. The form starts on Member, so a role that gets
 *  lost on the way shows. Returns the link the owner sends them. */
async function inviteAdmin(page: Page, email: string): Promise<string> {
  await page.goto("/team?as=owner");
  const form = page.getByRole("form", { name: "Invite someone" });
  await form.getByRole("textbox", { name: "Email" }).fill(email);
  await form.getByRole("button", { name: "Role: Member" }).click();
  await page.getByRole("menuitemradio", { name: "Admin" }).click();
  await form.getByRole("button", { name: "Create invite link" }).click();
  return page.getByRole("textbox", { name: "Invite link" }).inputValue();
}

test("a new person opens their invite signed out, and can create an account or sign in", async ({ context, page }) => {
  const email = "dana@example.com";
  const link = await inviteAdmin(page, email);
  await context.clearCookies();
  await page.goto(link);

  await expect(page.getByRole("heading", { name: "Join Rivera Restaurants" })).toBeVisible();
  /* A letter or two, then stars: the server and the page each mask it their own way. */
  await expect(page.getByRole("definition")).toHaveText([/^da?\*+@example\.com$/, "Admin"]);
  expect(await page.content()).not.toContain(email);

  const signUpDialog = page.getByRole("dialog", { name: "Sign up for FES AI" });
  const signInDialog = page.getByRole("dialog", { name: "Sign in to FES AI" });

  await page.getByRole("button", { name: "Create account" }).click();
  await expect(signUpDialog.getByText("Use the email you were invited with to join the team.")).toBeVisible();
  await signUpDialog.getByRole("button", { name: "Close" }).click();

  await page.getByRole("button", { name: "Sign in to accept" }).click();
  await expect(signInDialog).toBeVisible();

  /* This visit ends on the sign-up panel. The next one starts over. */
  await signInDialog.getByRole("button", { name: "Sign up" }).click();
  await signUpDialog.getByRole("button", { name: "Close" }).click();
  await page.getByRole("button", { name: "Sign in to accept" }).click();
  await expect(signInDialog).toBeVisible();
});

test("the invited person joins with the role they were given, and the used link still leads them in", async ({
  browser,
  page,
  signIn,
}) => {
  const dana = await signIn({ seat: "none", firstName: "Dana", lastName: "Ortiz" });

  const ownerContext = await browser.newContext();
  /* `staysOnThisMachine` covers the test's own context only. */
  await ownerContext.route(/^https?:\/\/(?!(localhost|127\.0\.0\.1)[:/])/, (route) => route.abort());
  const ownerPage = await ownerContext.newPage();
  const link = await inviteAdmin(ownerPage, dana.email);

  await page.goto(link);
  await page.getByRole("button", { name: "Accept invite" }).click();
  await expect(page.getByRole("heading", { name: "You're in" })).toBeVisible();
  await page.getByRole("button", { name: "Open FES AI" }).click();
  await expect(page.getByPlaceholder("Ask anything")).toBeVisible();

  /* Until she joins, her row has only her email on it. */
  const danasRow = ownerPage.getByRole("listitem").filter({ hasText: "Dana Ortiz" });
  await expect(danasRow.getByRole("button", { name: `Role for ${dana.email}: Admin` })).toBeVisible();

  await page.goto(link);
  await expect(page.getByRole("heading", { name: "This invite was already used" })).toBeVisible();
  await page.getByRole("button", { name: "Open FES AI" }).click();
  await expect(page.getByPlaceholder("Ask anything")).toBeVisible();

  await ownerContext.close();
});

test("someone in the wrong account reads which one they are in, and switches", async ({ page, signIn }) => {
  const link = await inviteAdmin(page, "dana@example.com");
  const alex = await signIn({ seat: "none", firstName: "Alex" });
  await page.goto(link);

  const accept = page.getByRole("button", { name: "Accept invite" });
  const wrongAccount = page.getByRole("heading", { name: "Wrong account" });
  await accept.click();
  await expect(wrongAccount).toBeVisible();
  await expect(page.getByText(`You're signed in as ${alex.email}.`)).toBeVisible();

  await page.getByRole("button", { name: "Switch account" }).click();
  await expect(wrongAccount).toBeHidden();
  await expect(page).toHaveURL(link);
  await expect(page.getByRole("heading", { name: "Join Rivera Restaurants" })).toBeVisible();
  /* Anyone still signed in would see this button again. */
  await expect(accept).toHaveCount(0);
});

test("a cancelled invite says so and leads to the front page", async ({ context, page }) => {
  const link = await inviteAdmin(page, "dana@example.com");
  const cancel = page.getByRole("button", { name: "Cancel the invite for dana@example.com" });
  await cancel.click();
  await expect(cancel).toBeHidden();

  await context.clearCookies();
  await page.goto(link);
  await expect(page.getByRole("heading", { name: "This invite was cancelled" })).toBeVisible();

  await page.getByRole("button", { name: "Go to FES AI" }).click();
  await expect(page).toHaveURL("/");
  await expect(page.getByRole("button", { name: "Request beta access" })).toBeVisible();
});
