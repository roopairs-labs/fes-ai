import { expect, test, type Page } from "@playwright/test";

import { visitSignedOut } from "../support/signed-out";

const WRONG_PASSWORD = "Password is incorrect. Try again, or use another method.";
const WRONG_CODE = "Incorrect code.";
const EMAIL_TAKEN = "That email address is taken. Please try another.";
const MIN_PASSWORD = 15;
const RULE = "Use at least 15 characters.";

/** Opens the dialog from the home page with the keyboard. Clerk refuses every
 *  attempt, except the password "right", which moves on to an emailed code. */
async function openDialog(page: Page, opener: "Sign in" | "Request beta access") {
  await visitSignedOut(page);
  await page.goto("/");
  const button = page.getByRole("button", { name: opener, exact: true });
  await button.waitFor();
  await page.evaluate(
    ({ wrongPassword, wrongCode, emailTaken, minPassword }) => {
      const { Clerk } = window as unknown as {
        Clerk: {
          __internal_environment?: unknown;
          __internal_state: {
            signInSignal: () => { signIn: Record<string, unknown> };
            signUpSignal: () => { signUp: Record<string, unknown> };
          };
        };
      };
      Clerk.__internal_environment = {
        userSettings: { passwordSettings: { min_length: minPassword } },
      };
      const { signInSignal, signUpSignal } = Clerk.__internal_state;
      const answer = (longMessage?: string) =>
        new Promise((resolve) =>
          setTimeout(resolve, 300, { error: longMessage ? { longMessage } : null }),
        );
      const { signIn } = signInSignal();
      Object.assign(signIn, {
        supportedSecondFactors: [{ strategy: "email_code" }],
        password({ password }: { password: string }) {
          if (password !== "right") return answer(wrongPassword);
          signIn.status = "needs_second_factor";
          return answer();
        },
        mfa: { sendEmailCode: () => answer(), verifyEmailCode: () => answer(wrongCode) },
        create: () => answer(),
        resetPasswordEmailCode: { sendCode: () => answer(), verifyCode: () => answer(wrongCode) },
      });
      Object.assign(signUpSignal().signUp, { password: () => answer(emailTaken) });
    },
    {
      wrongPassword: WRONG_PASSWORD,
      wrongCode: WRONG_CODE,
      emailTaken: EMAIL_TAKEN,
      minPassword: MIN_PASSWORD,
    },
  );
  await button.press("Enter");
  return { button, dialog: page.getByRole("dialog") };
}

for (const { opener, submit, error } of [
  { opener: "Sign in", submit: "Continue", error: WRONG_PASSWORD },
  { opener: "Request beta access", submit: "Create account", error: EMAIL_TAKEN },
] as const) {
  test(`"${opener}" keeps its fields named and announces a refusal`, async ({ page }) => {
    const { dialog } = await openDialog(page, opener);
    const email = dialog.getByLabel("Email", { exact: true });
    const password = dialog.getByLabel("Password", { exact: true });
    await expect(email).toBeFocused();
    await email.fill("jo@example.com");
    await password.fill("long enough, but wrong");
    await expect(dialog.getByText("Email", { exact: true })).toBeVisible();
    await expect(dialog.getByText("Password", { exact: true })).toBeVisible();

    const alert = dialog.getByRole("alert").last();
    await expect(alert).toBeEmpty();
    const region = await alert.elementHandle();

    const button = dialog.getByRole("button", { name: submit });
    await button.press("Enter");
    await expect(button).toBeDisabled();
    await expect(button).toBeFocused();

    await expect(alert).toHaveText(error);
    expect(await alert.evaluate((node, before) => node === before, region)).toBe(true);
    await expect(button).toBeEnabled();
    await expect(button).toBeFocused();
  });
}

test("the code step says which code it wants, and follows a switch to a backup code", async ({ page }) => {
  const { dialog } = await openDialog(page, "Sign in");
  await dialog.getByLabel("Email", { exact: true }).fill("jo@example.com");
  await dialog.getByLabel("Password", { exact: true }).fill("right");
  await page.keyboard.press("Enter");

  const code = dialog.getByRole("textbox", { name: "Code", exact: true });
  await expect(code).toBeFocused();
  await expect(code).toHaveAccessibleDescription("Enter the code we just emailed you.");
  await code.fill("000000");
  await page.keyboard.press("Enter");
  await expect(dialog.getByRole("alert")).toHaveText(WRONG_CODE);

  await dialog.getByRole("button", { name: "Use a backup code instead" }).press("Enter");
  const backup = dialog.getByRole("textbox", { name: "Backup code", exact: true });
  await expect(backup).toBeFocused();
  await expect(backup).toHaveAccessibleDescription("Enter one of your backup codes.");
});

for (const { screen, opener, field, refusal } of [
  { screen: "sign-up", opener: "Request beta access", field: "Password", refusal: EMAIL_TAKEN },
  { screen: "password reset", opener: "Sign in", field: "New password", refusal: WRONG_CODE },
] as const) {
  test(`${screen} gives the password rule first and explains a short one at the field`, async ({ page }) => {
    const { dialog } = await openDialog(page, opener);
    if (screen === "password reset") {
      await dialog.getByRole("button", { name: "Forgot password?" }).click();
      await expect(dialog.getByRole("heading")).toHaveText("Reset your password");
    }
    await dialog.getByLabel("Email", { exact: true }).fill("jo@example.com");
    if (screen === "password reset") {
      await page.keyboard.press("Enter");
      await dialog.getByLabel("Code", { exact: true }).fill("000000");
    }

    const password = dialog.getByLabel(field, { exact: true });
    await expect(dialog.getByText(RULE)).toBeVisible();
    await expect(password).toHaveAccessibleDescription(RULE);

    await password.fill("fourteen-chars");
    await page.keyboard.press("Enter");
    const atField = dialog.getByRole("alert").first();
    await expect(atField).toHaveText(`Too short. ${RULE}`);
    await expect(password).toHaveAccessibleDescription(`Too short. ${RULE}`);
    await expect(password).toBeFocused();

    await page.keyboard.type("!");
    await expect(atField).toBeEmpty();
    await expect(password).toHaveAccessibleDescription(RULE);
    await page.keyboard.press("Enter");
    await expect(dialog.getByRole("alert").last()).toHaveText(refusal);
  });
}

test("a short password filled in by a password manager gets the same message", async ({ page }) => {
  const { dialog } = await openDialog(page, "Request beta access");
  await dialog.getByLabel("Email", { exact: true }).fill("jo@example.com");
  const password = dialog.getByLabel("Password", { exact: true });
  await password.evaluate((input: HTMLInputElement) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, "fourteen-chars");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await dialog.getByRole("button", { name: "Create account" }).press("Enter");
  await expect(dialog.getByRole("alert").first()).toHaveText(`Too short. ${RULE}`);
  await expect(password).toBeFocused();
});

test("closing the dialog puts focus back on the button that opened it", async ({ page }) => {
  const { button, dialog } = await openDialog(page, "Sign in");
  await expect(dialog.getByLabel("Email", { exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(button).toBeFocused();
});

test("a window too short for the dialog scrolls it", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 256 });
  const { dialog } = await openDialog(page, "Sign in");
  for (const name of ["Close", "Sign up"]) {
    const control = dialog.getByRole("button", { name });
    await control.focus();
    await expect(control).toBeInViewport({ ratio: 1 });
  }
});
