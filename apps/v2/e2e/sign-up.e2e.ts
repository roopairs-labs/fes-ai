import { expect, test, type Page } from "@playwright/test";

import { visitSignedOut } from "./support/signed-out";

const EMAIL = "dana@example.com";
const PASSWORD = "correct horse battery";
const OFFLINE = "You're offline. Check your connection and try again.";

type SignUp = { created: unknown[] };
type ClerkWindow = {
  Clerk: {
    __internal_environment?: unknown;
    __internal_state: { signUpSignal: () => { signUp: SignUp } };
  };
};

/** Opens sign-up from the home page and fills in all but the name. Clerk
 *  accepts everything, keeps what each new account was created with, and
 *  reports no error when offline, which is what the real one does. */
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
    const accept = async () => ({ error: null });
    const created: unknown[] = [];
    Object.assign(Clerk.__internal_state.signUpSignal().signUp, {
      created,
      create(account: unknown) {
        created.push(account);
        return accept();
      },
      verifications: { sendEmailCode: accept, verifyEmailCode: accept },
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
    created: () =>
      page.evaluate(
        () => (window as unknown as ClerkWindow).Clerk.__internal_state.signUpSignal().signUp.created,
      ),
  };
}

test("the account gets the name as it was last typed", async ({ page }) => {
  const { dialog, name, submit, title, created } = await openSignUp(page);

  await name.fill("   ");
  await submit.click();
  await expect(name).toBeFocused();
  expect(await created()).toEqual([]);

  await name.fill("Dana Ortiz");
  await submit.click();
  await expect(title).toHaveText("Verify your email");
  const account = { emailAddress: EMAIL, password: PASSWORD, firstName: "Dana" };
  expect(await created()).toEqual([{ ...account, lastName: "Ortiz" }]);

  await dialog.getByRole("button", { name: "Back" }).click();
  await name.fill("Dana");
  await submit.click();
  await expect(title).toHaveText("Verify your email");
  expect(await created()).toEqual([{ ...account, lastName: "Ortiz" }, account]);
});

test("with no connection it says so, and never that a code was sent", async ({ page, context }) => {
  const { dialog, name, submit, title } = await openSignUp(page);
  const error = dialog.getByRole("alert").last();
  await name.fill("Dana Ortiz");

  await context.setOffline(true);
  await submit.click();
  await expect(error).toHaveText(OFFLINE);
  await expect(title).toHaveText("Create your account");

  await context.setOffline(false);
  await submit.click();
  await expect(title).toHaveText("Verify your email");

  await context.setOffline(true);
  await dialog.getByRole("button", { name: "Resend code" }).click();
  await expect(error).toHaveText(OFFLINE);
  await context.setOffline(false);
  await dialog.getByRole("button", { name: "Resend code" }).click();
  await expect(error).toBeEmpty();

  await context.setOffline(true);
  await dialog.getByLabel("Code", { exact: true }).fill("424242");
  await dialog.getByRole("button", { name: "Verify email" }).click();
  await expect(error).toHaveText(OFFLINE);
});
