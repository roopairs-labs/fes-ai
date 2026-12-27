import { expect, test } from "@playwright/test";

import { listenTo, OFFLINE, openDialog, REFUSED } from "./auth-dialog";

const RULE = "Use at least 15 characters.";

for (const { opener, submit, error } of [
  { opener: "Sign in", submit: "Continue", error: REFUSED.password },
  { opener: "Request beta access", submit: "Create account", error: REFUSED.email },
] as const) {
  test(`"${opener}" keeps its fields named and announces a refusal`, async ({ page }) => {
    const { dialog } = await openDialog(page, opener);
    const email = dialog.getByLabel("Email", { exact: true });
    const password = dialog.getByLabel("Password", { exact: true });
    await expect(email).toBeFocused();
    await email.fill("taken@example.com");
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
  /* Five letters: the rule for choosing a password must not stop someone
     signing in with an old, shorter one. */
  await dialog.getByLabel("Password", { exact: true }).fill("right");
  await page.keyboard.press("Enter");

  const code = dialog.getByRole("textbox", { name: "Code", exact: true });
  await expect(code).toBeFocused();
  await expect(code).toHaveAccessibleDescription("Enter the code we just emailed you.");
  await code.fill("000000");
  await page.keyboard.press("Enter");
  await expect(dialog.getByRole("alert")).toHaveText(REFUSED.code);

  await dialog.getByRole("button", { name: "Use a backup code instead" }).press("Enter");
  const backup = dialog.getByRole("textbox", { name: "Backup code", exact: true });
  await expect(backup).toBeFocused();
  await expect(backup).toHaveAccessibleDescription("Enter one of your backup codes.");
  await expect(backup).toHaveAttribute("inputmode", "text");
});

for (const { screen, opener, field, refusal } of [
  { screen: "sign-up", opener: "Request beta access", field: "Password", refusal: REFUSED.email },
  { screen: "password reset", opener: "Sign in", field: "New password", refusal: REFUSED.code },
] as const) {
  test(`${screen} gives the password rule first and explains a short one at the field`, async ({ page }) => {
    const { dialog } = await openDialog(page, opener);
    if (screen === "password reset") {
      await dialog.getByRole("button", { name: "Forgot password?" }).click();
      await expect(dialog.getByRole("heading")).toHaveText("Reset your password");
    }
    await dialog.getByLabel("Email", { exact: true }).fill("taken@example.com");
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

    const heard = await listenTo(atField);
    await page.keyboard.press("Enter");
    await expect.poll(heard).toEqual([`Too short. ${RULE}`]);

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

for (const { opener, name } of [
  { opener: "Sign in", name: "Continue with Google" },
  { opener: "Request beta access", name: "Sign up with Google" },
] as const) {
  test(`"${name}" with no connection says so, and can be tried again`, async ({ page, context }) => {
    const { dialog } = await openDialog(page, opener, { google: true });
    const google = dialog.getByRole("button", { name });
    await context.setOffline(true);
    await google.click();
    await expect(dialog.getByRole("alert").last()).toHaveText(OFFLINE);
    await expect(google).toBeEnabled();
  });
}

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
