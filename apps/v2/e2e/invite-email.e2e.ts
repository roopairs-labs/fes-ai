import type { APIRequestContext, Page } from "@playwright/test";

import { expect } from "./support/fixtures";
import { joinedAdmin, test } from "./support/invites";
import type { Email } from "./support/resend";
import { baseURL, OUTSIDE_URL } from "./support/server";

test.skip(process.env.E2E_INVITE_EMAIL !== "on", "Needs E2E_INVITE_EMAIL=on, so that the backend emails its invites.");

/** The Members page's invite form, and the row of someone who was invited. */
function invites(ownerPage: Page) {
  const form = ownerPage.getByRole("form", { name: "Invite someone" });
  return {
    form,
    row: (email: string) => ownerPage.getByRole("listitem").filter({ hasText: email }),
    async invite(email: string) {
      await form.getByRole("textbox", { name: "Email" }).fill(email);
      await form.getByRole("button", { name: "Send invite" }).click();
    },
  };
}

async function emailsTo(request: APIRequestContext, address: string): Promise<Email[]> {
  const response = await request.get(`${OUTSIDE_URL}/emails`, { params: { to: address } });
  return await response.json();
}

test("an owner invites someone by email, and they open it, make their account and get to work", async ({
  dana,
  ownerPage,
  page,
  request,
  setReply,
}, { project }) => {
  const { form, row, invite } = invites(ownerPage);
  await form.getByRole("button", { name: "Role: Member" }).click();
  await ownerPage.getByRole("menuitemradio", { name: "Admin" }).click();
  await invite(dana.email);
  await expect(row(dana.email)).toContainText(/Sent \w{3} \d/);
  const [email] = await emailsTo(request, dana.email);
  expect(email.subject).toBe("Sam Rivera invited you to Rivera Restaurants on FES AI");

  await page.setContent(email.html);
  await page.getByRole("link", { name: "Accept invite" }).click();
  await expect(page.getByRole("heading", { name: "Join Rivera Restaurants" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Email" })).toHaveValue(dana.email);
  await page.getByRole("textbox", { name: "Name" }).fill("Dana Ortiz");
  await page.getByRole("textbox", { name: "Password" }).fill("correct horse battery");
  /* Our server makes the account. If it couldn't, the page would ask for a code. */
  const account = page.waitForResponse("**/invite/account");
  await page.getByRole("button", { name: "Create account" }).click();
  expect(await (await account).json()).toEqual({ userId: dana.id, ticket: expect.any(String) });

  const question = `Why is our walk-in at 50F? (${project.name})`;
  await setReply({ to: question, steps: [{ text: "Check the condenser coil first." }] });
  await page.getByPlaceholder("Ask anything").fill(question);
  await page.getByPlaceholder("Ask anything").press("Enter");
  await expect(page.getByText("Check the condenser coil first.")).toBeVisible();

  await expect(joinedAdmin(ownerPage, dana)).toBeVisible();
  await invite(dana.email);
  await expect(form.getByRole("alert")).toHaveText(`${dana.email} is already a member of this workspace.`);
  /* Only now, because a second email would come after the row says sent. */
  expect(await emailsTo(request, dana.email)).toEqual([email]);
});

test("an email that didn't go out, or may not have, never shows as sent", async ({ ownerPage }) => {
  const { row, invite } = invites(ownerPage);
  await invite("refused@example.com");
  await expect(row("refused@example.com")).toContainText("The email wasn't sent. Resend it, or copy the link.");
  await invite("outage@example.com");
  await expect(row("outage@example.com")).toContainText("We can't tell if the email went out. Resend it, or copy the link.");
});

test("someone who asks for access is told a yes comes by email, and only a yes does", async ({
  browser,
  page,
  request,
  signIn,
}) => {
  await signIn({ seat: "platform-admin" });
  const office = await browser.newContext({ baseURL, storageState: await page.context().storageState() });
  const requests = await office.newPage();
  await requests.goto("/settings/access-requests");
  const decide = async (email: string, decision: string) => {
    const card = requests.locator(`[data-request="${email}"]`);
    await card.getByRole("button", { name: decision }).click();
    await expect(card).toBeHidden();
  };
  const ask = async (firstName: string) => {
    const { email } = await signIn({ seat: "none", firstName, lastName: "Ortiz" });
    await page.goto("/");
    await page.getByRole("textbox", { name: "Company" }).fill(`${firstName}'s Diner`);
    await page.getByRole("button", { name: "Request access" }).click();
    await expect(page.getByText("If we approve your beta request, we'll email you an invite.")).toBeVisible();
    return email;
  };

  const refused = await ask("Rae");
  await decide(refused, "Deny");
  await expect(page.getByRole("heading", { name: "Your request wasn't approved" })).toBeVisible();

  const approved = await ask("Dana");
  await decide(approved, "Approve as owner");
  await expect(page.getByRole("heading", { name: "Join Dana's Diner" })).toBeVisible();
  await expect.poll(async () => (await emailsTo(request, approved)).length).toBe(1);
  expect(await emailsTo(request, refused)).toEqual([]);
  await office.close();
});
