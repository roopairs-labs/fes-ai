import type { Page } from "@playwright/test";

import { clerkScript, PERSON_COOKIE, personCookie } from "./clerk-browser";
import { test as base } from "./fixtures";
import type { Person } from "./people";
import { OUTSIDE_URL } from "./server";

/** Two people for a test about an invite. */
export const test = base.extend<{
  /** The Members page of a new workspace, Rivera Restaurants, in its owner's
   *  own browser. `page` belongs to whoever opens the invite. */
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
    await ownerPage.goto("/settings/members?as=owner");
    await provide(ownerPage);
    await context.close();
  },
  dana: async ({ context, page, signIn }, provide) => {
    const dana = await signIn({ seat: "none", firstName: "Dana", lastName: "Ortiz" });
    await context.clearCookies();
    const cookie = `${PERSON_COOKIE}=${personCookie(dana)}; path=/`;
    await page.route(`${OUTSIDE_URL}/clerk.js`, (route) =>
      route.fulfill({
        contentType: "text/javascript",
        headers: { "Access-Control-Allow-Origin": "*" },
        body: `${clerkScript()};(${answerForms})(${JSON.stringify(dana)}, ${JSON.stringify(cookie)})`,
      }),
    );
    await provide(dana);
  },
});

/** Runs in the page, right after the stand-in for Clerk, which answers no form
 *  by itself. */
function answerForms(person: Person, cookie: string) {
  const { Clerk } = window as unknown as {
    Clerk: {
      __internal_environment?: object;
      __internal_state: { signInSignal(): { signIn: object }; signUpSignal(): { signUp: { status?: string } } };
      load(): Promise<void>;
    };
  };
  const { signIn } = Clerk.__internal_state.signInSignal();
  const { signUp } = Clerk.__internal_state.signUpSignal();
  const accept = async () => ({ error: null });
  const checkAddress = async (address: string) => ({
    error: address === person.email ? null : new Error(`"${address}" is not ${person.email}.`),
  });
  const finalize = async () => {
    document.cookie = cookie;
    await Clerk.load();
    return accept();
  };

  /* The form asks for a name only when Clerk keeps names. */
  Clerk.__internal_environment = { userSettings: { attributes: { first_name: { enabled: true } } } };
  Object.assign(signIn, {
    status: "complete",
    password: ({ identifier }: { identifier: string }) => checkAddress(identifier),
    ticket: async ({ ticket }: { ticket: string }) => ({
      error: ticket.endsWith(person.id) ? null : new Error(`"${ticket}" is not for ${person.id}.`),
    }),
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

/** An admin who has joined, in the owner's list. Until someone joins, their row
 *  has only their email on it. */
export function joinedAdmin(ownerPage: Page, { firstName, lastName, email }: Person) {
  const row = ownerPage.getByRole("listitem").filter({ hasText: `${firstName} ${lastName}` });
  return row.getByRole("button", { name: `Role for ${email}: Admin` });
}
