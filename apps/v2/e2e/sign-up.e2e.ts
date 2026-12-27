import { expect, test, type Page } from "@playwright/test";

import { visitSignedOut } from "./support/signed-out";

const EMAIL = "dana@example.com";
const PASSWORD = "correct horse battery";
const OFFLINE = "You're offline. Check your connection and try again.";

type SignUp = { created: unknown[]; codesSent: number };
type ClerkWindow = {
  Clerk: {
    __internal_environment?: unknown;
    __internal_state: { signUpSignal: () => { signUp: SignUp } };
  };
};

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
