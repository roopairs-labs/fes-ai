import type { Page } from "@playwright/test";

import { expect } from "./support/fixtures";
import { joinedAdmin, test } from "./support/invites";

/** Invites someone as an admin and returns the link the owner sends them. The
 *  form starts on Member, so a role that gets lost on the way shows. */
async function inviteAdmin(ownerPage: Page, email: string): Promise<string> {
  const form = ownerPage.getByRole("form", { name: "Invite someone" });
  await form.getByRole("textbox", { name: "Email" }).fill(email);
  await form.getByRole("button", { name: "Role: Member" }).click();
  await ownerPage.getByRole("menuitemradio", { name: "Admin" }).click();
  await form.getByRole("button", { name: "Create invite link" }).click();
  return ownerPage.getByRole("textbox", { name: "Invite link" }).inputValue();
}

test("a new person signs up on their invite and is in, with the role they were given", async ({
  dana,
  ownerPage,
  page,
}) => {
  await page.goto(await inviteAdmin(ownerPage, dana.email));
  await expect(page.getByRole("heading", { name: "Join Rivera Restaurants" })).toBeVisible();
  await expect(page.getByText("Sam Rivera invited you to join as an admin.")).toBeVisible();
  const email = page.getByRole("textbox", { name: "Email" });
  await expect(email).toHaveValue(dana.email);
  await expect(email).not.toBeEditable();

  await page.getByRole("textbox", { name: "Name" }).fill("Dana Ortiz");
  await page.getByRole("textbox", { name: "Password" }).fill("correct horse battery");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByText(`Enter the 6-digit code we sent to ${dana.email}.`)).toBeVisible();
  await page.getByRole("textbox", { name: "Code" }).fill("424242");
  await page.getByRole("button", { name: "Verify email" }).click();

  await expect(page.getByPlaceholder("Ask anything")).toBeVisible();
  await expect(joinedAdmin(ownerPage, dana)).toBeVisible();
});

test("someone with an account signs in, accepts and is in, and the used link still leads them there", async ({
  dana,
  ownerPage,
  page,
}) => {
  const link = await inviteAdmin(ownerPage, dana.email);
  await page.goto(link);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Welcome back" })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const email = page.getByRole("textbox", { name: "Email" });
  /* The page may have filled it in already. */
  if ((await email.inputValue()) === "") await email.fill(dana.email);
  await page.getByRole("textbox", { name: "Password" }).fill("correct horse battery");
  await page.getByRole("button", { name: "Continue" }).click();

  await page.getByRole("button", { name: "Accept invite" }).click();
  await expect(page.getByPlaceholder("Ask anything")).toBeVisible();
  await expect(joinedAdmin(ownerPage, dana)).toBeVisible();

  await page.goto(link);
  await expect(page.getByRole("heading", { name: "This invite was already used" })).toBeVisible();
  await page.getByRole("button", { name: "Open FES AI" }).click();
  await expect(page.getByPlaceholder("Ask anything")).toBeVisible();
});

test("someone in the wrong account reads both addresses and switches", async ({ ownerPage, page, signIn }) => {
  const alex = await signIn({ seat: "none", firstName: "Alex" });
  await page.goto(await inviteAdmin(ownerPage, "dana@example.com"));
  await expect(page.getByRole("heading", { name: "Wrong account" })).toBeVisible();
  const addresses = `You're signed in as ${alex.email}, and this invite is for dana@example.com.`;
  await expect(page.getByText(addresses)).toBeVisible();

  await page.getByRole("button", { name: "Switch account" }).click();
  /* Only someone signed out gets the form. */
  await expect(page.getByRole("textbox", { name: "Email" })).toHaveValue("dana@example.com");
});

test("a cancelled invite says so and leads to the front page", async ({ ownerPage, page }) => {
  const link = await inviteAdmin(ownerPage, "dana@example.com");
  const cancel = ownerPage.getByRole("button", { name: "Cancel the invite for dana@example.com" });
  await cancel.click();
  await expect(cancel).toBeHidden();

  await page.goto(link);
  await expect(page.getByRole("heading", { name: "This invite was cancelled" })).toBeVisible();
  await page.getByRole("button", { name: "Go to FES AI" }).click();
  await expect(page).toHaveURL("/");
  await expect(page.getByRole("button", { name: "Request beta access" })).toBeVisible();
});
