import type { Page } from "@playwright/test";

import { clerkScript, PERSON_COOKIE, personCookie } from "./support/clerk-browser";
import { expect, test as base } from "./support/fixtures";
import type { Person } from "./support/people";
import { OUTSIDE_URL } from "./support/server";

const test = base.extend<{
  /** The Team page of a new workspace, Rivera Restaurants, in its owner's own
   *  browser. `page` belongs to whoever opens the invite. */
  ownerPage: Page;
  /** Dana Ortiz, signed out. In `page` she can sign up or sign in. An invite
   *  needs her address, and the harness makes that up along with her, so the
   *  server knows her before she signs up. */
  dana: Person;
}>({
  ownerPage: async ({ browser }, provide) => {
    const context = await browser.newContext();
    /* `staysOnThisMachine` covers the test's own context only. */
    await context.route(/^https?:\/\/(?!(localhost|127\.0\.0\.1)[:/])/, (route) => route.abort());
    const ownerPage = await context.newPage();
    await ownerPage.goto("/team?as=owner");
    await provide(ownerPage);
    await context.close();
  },
  dana: async ({ context, page, signIn }, provide) => {
    const dana = await signIn({ seat: "none", firstName: "Dana", lastName: "Ortiz" });
    await context.clearCookies();
    const cookie = `${PERSON_COOKIE}=${personCookie(dana)}; path=/`;
    const answers = `(${answerForms})(${JSON.stringify(dana)}, ${JSON.stringify(cookie)})`;
    await page.route(`${OUTSIDE_URL}/clerk.js`, (route) =>
      route.fulfill({
        contentType: "text/javascript",
        headers: { "Access-Control-Allow-Origin": "*" },
        /* The app loads this twice. */
        body: `if (!("Clerk" in window)) { ${clerkScript()}; ${answers}; }`,
      }),
    );
    await provide(dana);
  },
});

/** Runs in the page, right after the stand-in for Clerk. On its own that one
 *  answers no form and never tells the page that someone came in. */
function answerForms(person: Person, cookie: string) {
  const { Clerk } = window as unknown as {
    Clerk: {
      load(): Promise<void>;
      __internal_state: { signInSignal(): { signIn: object }; signUpSignal(): { signUp: { status?: string } } };
    };
  };
  const { signIn } = Clerk.__internal_state.signInSignal();
  const { signUp } = Clerk.__internal_state.signUpSignal();
  const listeners = new Set<() => void>();
  const accept = async () => ({ error: null });
  const checkAddress = async (address: string) => ({
    error: address === person.email ? null : new Error(`"${address}" is not ${person.email}.`),
  });
  const finalize = async () => {
    document.cookie = cookie;
    await Clerk.load();
    for (const listener of listeners) listener();
    return accept();
  };

  Object.assign(Clerk, {
    /* The form asks for a name only when Clerk keeps names. */
    __internal_environment: { userSettings: { attributes: { first_name: { enabled: true } } } },
    addListener(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  });
  Object.assign(signIn, {
    status: "complete",
    password: ({ identifier }: { identifier: string }) => checkAddress(identifier),
    finalize,
  });
  Object.assign(signUp, {
    createdUserId: person.id,
    create: ({ emailAddress }: { emailAddress: string }) => checkAddress(emailAddress),
    verifications: {
      sendEmailCode: accept,
      verifyEmailCode() {
        signUp.status = "complete";
        return accept();
      },
    },
    finalize,
  });
}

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

/** An admin who has joined, in the owner's list. Until someone joins, their row
 *  has only their email on it. */
function joinedAdmin(ownerPage: Page, { firstName, lastName, email }: Person) {
  const row = ownerPage.getByRole("listitem").filter({ hasText: `${firstName} ${lastName}` });
  return row.getByRole("button", { name: `Role for ${email}: Admin` });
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
