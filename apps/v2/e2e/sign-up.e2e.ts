import { expect, test, type Page } from "@playwright/test";
import { api } from "@whirl/backend/convex/_generated/api";
import { getFunctionName, type FunctionReturnType } from "convex/server";

import type { InvitedAccount } from "@/lib/invited-account";
import { visitSignedOut } from "./support/signed-out";

const EMAIL = "dana@example.com";
const PASSWORD = "correct horse battery";
const OFFLINE = "You're offline. Check your connection and try again.";

type SignUp = {
  created: unknown[];
  codesSent: number;
  codesTried: number;
  status?: string;
  verifications: object;
};
type ClerkWindow = {
  Clerk: {
    __internal_environment?: unknown;
    __internal_state: { signUpSignal: () => { signUp: SignUp } };
  };
};

type InviteWindow = {
  Clerk: {
    __internal_state: {
      signInSignal: () => { signIn: { asked: unknown[]; status?: string } };
      signUpSignal: () => { signUp: object };
    };
  };
};

/** The stand-in's sign-up, for a test to change how it answers. */
const answerWith = (page: Page, answers: { refuse?: string; signInFailsOnce?: string }) =>
  page.evaluate(({ refuse, signInFailsOnce }) => {
    class Refusal extends Error {
      static kind = "ClerkAPIResponseError";
      constructor(readonly errors: { code: string }[]) {
        super("Refused by Clerk");
      }
    }
    const { signUp } = (window as unknown as ClerkWindow).Clerk.__internal_state.signUpSignal();
    let failure = signInFailsOnce ? { longMessage: signInFailsOnce } : null;
    Object.assign(signUp, {
      codesTried: 0,
      ...(refuse && { create: async () => ({ error: new Refusal([{ code: refuse }]) }) }),
      async finalize() {
        const error = failure;
        failure = null;
        return { error };
      },
      verifications: {
        ...signUp.verifications,
        async verifyEmailCode() {
          signUp.codesTried += 1;
          signUp.status = "complete";
          return { error: null };
        },
      },
    });
  }, answers);

/** Opens sign-up from the home page and fills in all but the name. Clerk
 *  accepts everything and keeps what it was asked for. Offline it reports no
 *  error either, which is what the real one does. */
async function openSignUp(page: Page) {
  await visitSignedOut(page);
  await page.goto("/");
  const opener = page.getByRole("button", { name: "Request beta access", exact: true });
  await opener.waitFor();
  await page.evaluate(() => {
    const { Clerk } = window as unknown as ClerkWindow;
    Clerk.__internal_environment = {
      userSettings: { attributes: { first_name: { enabled: true } } },
    };
    const { signUp } = Clerk.__internal_state.signUpSignal();
    const accept = async () => ({ error: null });
    Object.assign(signUp, {
      created: [],
      codesSent: 0,
      create(account: unknown) {
        signUp.created.push(account);
        return accept();
      },
      verifications: {
        sendEmailCode() {
          signUp.codesSent += 1;
          return accept();
        },
        verifyEmailCode: accept,
      },
    });
  });
  await opener.click();

  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Email", { exact: true }).fill(EMAIL);
  await dialog.getByLabel("Password", { exact: true }).fill(PASSWORD);
  return {
    dialog,
    name: dialog.getByLabel("Name", { exact: true }),
    submit: dialog.getByRole("button", { name: "Create account" }),
    title: dialog.getByRole("heading"),
    asked: () =>
      page.evaluate(() => {
        const { Clerk } = window as unknown as ClerkWindow;
        const { created, codesSent } = Clerk.__internal_state.signUpSignal().signUp;
        return { created, codesSent };
      }),
  };
}

test("the account gets the name as it was last typed", async ({ page }) => {
  const { dialog, name, submit, title, asked } = await openSignUp(page);

  await name.fill("   ");
  await submit.click();
  await expect(name).toBeFocused();
  expect((await asked()).created).toEqual([]);

  await name.fill("Dana Ortiz");
  await submit.click();
  await expect(title).toHaveText("Verify your email");
  const account = { emailAddress: EMAIL, password: PASSWORD, firstName: "Dana" };
  expect((await asked()).created).toEqual([{ ...account, lastName: "Ortiz" }]);

  await dialog.getByRole("button", { name: "Back" }).click();
  await name.fill("Dana");
  await submit.click();
  await expect(title).toHaveText("Verify your email");
  expect((await asked()).created).toEqual([{ ...account, lastName: "Ortiz" }, account]);
});

test("with no connection it says so, and never that a code was sent", async ({ page, context }) => {
  const { dialog, name, submit, title, asked } = await openSignUp(page);
  const error = dialog.getByRole("alert").last();
  await name.fill("Dana Ortiz");

  await context.setOffline(true);
  await submit.click();
  await expect(error).toHaveText(OFFLINE);
  await expect(title).toHaveText("Create your account");
  expect((await asked()).codesSent).toBe(0);

  await context.setOffline(false);
  await submit.click();
  await expect(title).toHaveText("Verify your email");

  await context.setOffline(true);
  await dialog.getByRole("button", { name: "Send a new code" }).click();
  await expect(error).toHaveText(OFFLINE);
  await context.setOffline(false);
  await dialog.getByRole("button", { name: "Send a new code" }).click();
  await expect(error).toBeEmpty();

  await context.setOffline(true);
  await dialog.getByLabel("Code", { exact: true }).fill("424242");
  await dialog.getByRole("button", { name: "Verify email" }).click();
  await expect(error).toHaveText(OFFLINE);
});

test("a code that worked isn't asked for again when signing in fails after it", async ({ page }) => {
  const { dialog, name, submit } = await openSignUp(page);
  await answerWith(page, { signInFailsOnce: "Couldn't start your session." });
  await name.fill("Dana Ortiz");
  await submit.click();
  await dialog.getByLabel("Code", { exact: true }).fill("424242");
  const verify = dialog.getByRole("button", { name: "Verify email" });
  await verify.click();
  await expect(dialog.getByRole("alert").last()).toHaveText("Couldn't start your session.");

  await verify.click();
  await expect(dialog).toBeHidden();
  const codesTried = await page.evaluate(
    () => (window as unknown as ClerkWindow).Clerk.__internal_state.signUpSignal().signUp.codesTried,
  );
  expect(codesTried).toBe(1);
});

test("someone who signed in from another tab isn't told to sign in again", async ({ page }) => {
  const { dialog, name, submit } = await openSignUp(page);
  await answerWith(page, { refuse: "session_exists" });
  await name.fill("Dana Ortiz");
  await Promise.all([page.waitForEvent("load"), submit.click()]);
  await expect(dialog).toBeHidden();
});

const INVITE: FunctionReturnType<typeof api.membership.invites.preview> = {
  workspaceName: "Acme Kitchens",
  inviterName: "Olive Owner",
  email: EMAIL,
  role: "member",
  status: "valid",
  emailProven: true,
  viewer: "signed_out",
};
const INVITE_TOKEN = "sample_invite_".padEnd(43, "x");

/** Opens the invite we emailed and presses Create account, with our server
 *  answering `account`. Clerk takes its ticket and knows no password yet. */
async function signUpFromInvite(page: Page, account: InvitedAccount) {
  await visitSignedOut(page, { [getFunctionName(api.membership.invites.preview)]: INVITE });
  const sent: unknown[] = [];
  await page.route("**/invite/account", (route) => {
    sent.push(route.request().postDataJSON());
    return route.fulfill({ json: account });
  });
  await page.goto(`/invite/${INVITE_TOKEN}`);
  const password = page.getByLabel("Password", { exact: true });
  await password.waitFor();
  await page.evaluate(() => {
    const { signInSignal, signUpSignal } = (window as unknown as InviteWindow).Clerk.__internal_state;
    const asked: unknown[] = [];
    const accept = async () => ({ error: null });
    const { signIn } = signInSignal();
    Object.assign(signIn, {
      asked,
      ticket(params: unknown) {
        asked.push(params);
        signIn.status = "complete";
        return accept();
      },
      password: async () => ({ error: { message: "Couldn't find your account." } }),
      finalize() {
        asked.push("finalize");
        return accept();
      },
    });
    Object.assign(signUpSignal().signUp, { create: accept, verifications: { sendEmailCode: accept } });
  });
  await password.fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  return {
    sent,
    error: page.locator("form").getByRole("alert"),
    verify: page.getByRole("heading", { name: "Verify your email" }),
    asked: () =>
      page.evaluate(() => (window as unknown as InviteWindow).Clerk.__internal_state.signInSignal().signIn.asked),
  };
}

test("from the invite we emailed, our server makes the account and nobody types a code", async ({ page }) => {
  const { sent, asked, verify } = await signUpFromInvite(page, { userId: "user_dana", ticket: "the-ticket" });
  await expect.poll(asked).toEqual([{ ticket: "the-ticket" }, "finalize"]);
  expect(sent).toEqual([{ token: INVITE_TOKEN, password: PASSWORD }]);
  await expect(verify).toBeHidden();
});

test("when our server can't make it, they get the code and no error", async ({ page }) => {
  const { verify, error } = await signUpFromInvite(page, null);
  await expect(verify).toBeVisible();
  await expect(error).toBeEmpty();
});

test("a password Clerk won't take is said on the form", async ({ page }) => {
  const { verify, error } = await signUpFromInvite(page, { refused: "Found in a data breach." });
  await expect(error).toHaveText("Found in a data breach.");
  await expect(verify).toBeHidden();
});
