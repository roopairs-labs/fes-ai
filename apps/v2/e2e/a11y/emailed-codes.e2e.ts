import { expect, test, type Locator, type Page } from "@playwright/test";

import {
  askedOfClerk,
  CODE,
  dropFinish,
  holdAnswers,
  LEAKED_PASSWORD,
  listenTo,
  loseNextRequest,
  OFFLINE,
  openDialog,
  REFUSED,
  signInElsewhere,
} from "./auth-dialog";

/** From the open sign-in dialog to the screen that asks for a new password. */
async function askForReset(page: Page, dialog: Locator, email = "jo@example.com") {
  await dialog.getByRole("button", { name: "Forgot password?" }).click();
  await expect(dialog.getByRole("heading")).toHaveText("Reset your password");
  await dialog.getByLabel("Email", { exact: true }).fill(email);
  await page.keyboard.press("Enter");
  await expect(dialog.getByRole("heading")).toHaveText("Set a new password");
}

/** Every screen that asks for an emailed code, and the way there. */
const CODE_SCREENS = [
  {
    screen: "sign-in code",
    opener: "Sign in",
    async open(page: Page, dialog: Locator) {
      await dialog.getByLabel("Email", { exact: true }).fill("jo@example.com");
      await dialog.getByRole("button", { name: "Email me a code" }).press("Enter");
      await expect(dialog.getByRole("heading")).toHaveText("Check your email");
    },
  },
  {
    screen: "two-factor",
    opener: "Sign in",
    async open(page: Page, dialog: Locator) {
      await dialog.getByLabel("Email", { exact: true }).fill("jo@example.com");
      await dialog.getByLabel("Password", { exact: true }).fill("right");
      await page.keyboard.press("Enter");
    },
  },
  { screen: "password reset", opener: "Sign in", open: askForReset },
  {
    screen: "email verification",
    opener: "Request beta access",
    async open(page: Page, dialog: Locator) {
      await dialog.getByLabel("Email", { exact: true }).fill("jo@example.com");
      await dialog.getByLabel("Password", { exact: true }).fill("a password nobody leaked");
      await page.keyboard.press("Enter");
    },
  },
] as const;

/** Types what the screen asks for, ready for Enter. */
async function fillIn(dialog: Locator) {
  await dialog.getByLabel("Code", { exact: true }).fill(CODE);
  const password = dialog.getByLabel("New password", { exact: true });
  if (await password.isVisible()) await password.fill("a password nobody leaked");
}

test("a refused new password can be changed without a new code", async ({ page }) => {
  const { dialog } = await openDialog(page, "Sign in");
  await askForReset(page, dialog);
  const code = dialog.getByLabel("Code", { exact: true });
  const password = dialog.getByLabel("New password", { exact: true });
  await password.fill(LEAKED_PASSWORD);
  await code.fill(CODE);
  await page.keyboard.press("Enter");

  await expect(dialog.getByRole("alert").last()).toHaveText(REFUSED.leaked);
  await expect(code).toBeHidden();
  await expect(password).toBeFocused();

  await password.fill("a password nobody leaked");
  await page.keyboard.press("Enter");
  await expect(dialog).toBeHidden();
  expect(await askedOfClerk(page)).toEqual({ codes: 1, reset: { signOutOfOtherSessions: true } });
});

test("a refused code stays on screen to be corrected", async ({ page }) => {
  const { dialog } = await openDialog(page, "Sign in");
  await askForReset(page, dialog);
  const code = dialog.getByLabel("Code", { exact: true });
  await code.fill("000000");
  await dialog.getByLabel("New password", { exact: true }).fill("a password nobody leaked");
  await page.keyboard.press("Enter");
  await expect(dialog.getByRole("alert").last()).toHaveText(REFUSED.code);

  await code.fill(CODE);
  await page.keyboard.press("Enter");
  await expect(dialog).toBeHidden();
});

test("asking for a reset code with no connection says so, and can be tried again", async ({ page, context }) => {
  const { dialog } = await openDialog(page, "Sign in");
  await dialog.getByRole("button", { name: "Forgot password?" }).click();
  await expect(dialog.getByRole("heading")).toHaveText("Reset your password");
  await dialog.getByLabel("Email", { exact: true }).fill("jo@example.com");
  await context.setOffline(true);
  await page.keyboard.press("Enter");
  await expect(dialog.getByRole("alert")).toHaveText(OFFLINE);

  await context.setOffline(false);
  await page.keyboard.press("Enter");
  await expect(dialog.getByRole("heading")).toHaveText("Set a new password");
  expect(await askedOfClerk(page)).toEqual({ codes: 1 });
});

test("a reset code that can't be sent says so, and can be tried again", async ({ page }) => {
  const { dialog } = await openDialog(page, "Sign in");
  await dialog.getByRole("button", { name: "Forgot password?" }).click();
  await expect(dialog.getByRole("heading")).toHaveText("Reset your password");
  await dialog.getByLabel("Email", { exact: true }).fill("jo@example.com");
  await loseNextRequest(page);
  await page.keyboard.press("Enter");
  await expect(dialog.getByRole("alert")).toHaveText("Couldn't send a code. Try again.");

  await page.keyboard.press("Enter");
  await expect(dialog.getByRole("heading")).toHaveText("Set a new password");
  expect(await askedOfClerk(page)).toEqual({ codes: 1 });
});

test("a reset with no connection says so, and carries on where it was", async ({ page, context }) => {
  const { dialog } = await openDialog(page, "Sign in");
  await askForReset(page, dialog);
  const code = dialog.getByLabel("Code", { exact: true });
  const password = dialog.getByLabel("New password", { exact: true });
  const error = dialog.getByRole("alert").last();
  const status = dialog.getByRole("status");
  await code.fill(CODE);
  await password.fill(LEAKED_PASSWORD);

  await context.setOffline(true);
  await password.press("Enter");
  await expect(error).toHaveText(OFFLINE);
  await expect(code).toHaveValue(CODE);
  const heard = await listenTo(status);
  await dialog.getByRole("button", { name: "Send a new code" }).click();
  await expect.poll(heard).toEqual(["Sending…"]);
  await expect(status).toBeEmpty();
  expect(await heard()).toEqual(["Sending…"]);

  await context.setOffline(false);
  await password.press("Enter");
  await expect(error).toHaveText(REFUSED.leaked);
  await expect(code).toBeHidden();

  await context.setOffline(true);
  await password.fill("a password nobody leaked");
  await password.press("Enter");
  await expect(error).toHaveText(OFFLINE);
  await expect(code).toBeHidden();

  await context.setOffline(false);
  await password.press("Enter");
  await expect(dialog).toBeHidden();
  expect(await askedOfClerk(page)).toEqual({ codes: 1, reset: { signOutOfOtherSessions: true } });
});

test("a code that got lost on the way doesn't count as accepted", async ({ page }) => {
  const { dialog } = await openDialog(page, "Sign in");
  await askForReset(page, dialog);
  const code = dialog.getByLabel("Code", { exact: true });
  const password = dialog.getByLabel("New password", { exact: true });
  await code.fill(CODE);
  await password.fill("a password nobody leaked");
  await loseNextRequest(page);
  await password.press("Enter");
  await expect(dialog.getByRole("alert").last()).toHaveText(REFUSED.unverified);
  await expect(code).toHaveValue(CODE);

  await password.press("Enter");
  await expect(dialog).toBeHidden();
});

test("signing in with no connection says so", async ({ page, context }) => {
  const { dialog } = await openDialog(page, "Sign in");
  await dialog.getByLabel("Email", { exact: true }).fill("jo@example.com");
  await dialog.getByLabel("Password", { exact: true }).fill("right");
  await context.setOffline(true);
  await page.keyboard.press("Enter");
  await expect(dialog.getByRole("alert").last()).toHaveText(OFFLINE);

  await context.setOffline(false);
  await page.keyboard.press("Enter");
  await expect(dialog.getByRole("heading")).toHaveText("Two-factor authentication");
});

test("a long email address wraps instead of being cut off", async ({ page }) => {
  const { dialog } = await openDialog(page, "Sign in");
  await askForReset(page, dialog, `${"long.name.".repeat(6)}jo@example.com`);
  expect(await dialog.evaluate((node) => node.scrollWidth - node.clientWidth)).toBe(0);
});

test("signing in with a leaked password leads to a reset", async ({ page }) => {
  const { dialog } = await openDialog(page, "Sign in");
  await dialog.getByLabel("Email", { exact: true }).fill("jo@example.com");
  await dialog.getByLabel("Password", { exact: true }).fill(LEAKED_PASSWORD);
  await page.keyboard.press("Enter");

  await expect(dialog.getByRole("heading")).toHaveText("Reset your password");
  const email = dialog.getByLabel("Email", { exact: true });
  await expect(email).toBeFocused();
  await expect(email).toHaveValue("jo@example.com");
  await expect(email).toHaveAccessibleDescription(/found in an online data breach/);
});

test("an emailed code signs someone in without a password", async ({ page }) => {
  const { dialog } = await openDialog(page, "Sign in");
  const email = dialog.getByLabel("Email", { exact: true });
  const emailMe = dialog.getByRole("button", { name: "Email me a code" });
  await emailMe.press("Enter");
  await expect(email).toBeFocused();
  expect(await askedOfClerk(page)).toEqual({ codes: 0 });

  await email.fill("nobody@example.com");
  await emailMe.press("Enter");
  await expect(dialog.getByRole("alert")).toHaveText(REFUSED.unknown);
  await expect(emailMe).toBeFocused();

  await email.fill("jo@example.com");
  await emailMe.press("Enter");
  await expect(dialog.getByRole("heading")).toHaveText("Check your email");
  const code = dialog.getByLabel("Code", { exact: true });
  await expect(code).toBeFocused();
  await expect(code).toHaveAccessibleDescription("Enter the 6-digit code we sent to jo@example.com.");
  await page.keyboard.type("000000");
  await page.keyboard.press("Enter");
  await expect(dialog.getByRole("alert")).toHaveText(REFUSED.code);

  await code.fill(CODE);
  await page.keyboard.press("Enter");
  await expect(dialog).toBeHidden();
  expect(await askedOfClerk(page)).toEqual({ codes: 1 });
});

test("an emailed code doesn't skip a second factor", async ({ page }) => {
  const { dialog } = await openDialog(page, "Sign in");
  await dialog.getByLabel("Email", { exact: true }).fill("secured@example.com");
  await dialog.getByRole("button", { name: "Email me a code" }).press("Enter");
  await dialog.getByLabel("Code", { exact: true }).fill(CODE);
  await page.keyboard.press("Enter");
  await expect(dialog.getByRole("heading")).toHaveText("Two-factor authentication");
  await expect(dialog.getByLabel("Code", { exact: true })).toHaveValue("");
});

test("the code screen names the address the code went to", async ({ page }) => {
  const { dialog } = await openDialog(page, "Sign in");
  const email = dialog.getByLabel("Email", { exact: true });
  await email.fill("jo@example.com");
  await dialog.getByRole("button", { name: "Email me a code" }).click();
  await email.fill("sam@example.com");
  await expect(dialog.getByLabel("Code", { exact: true })).toHaveAccessibleDescription(
    "Enter the 6-digit code we sent to jo@example.com.",
  );
});

test("someone who asks for a reset while a code is on its way stays there", async ({ page }) => {
  const { dialog } = await openDialog(page, "Sign in");
  await dialog.getByLabel("Email", { exact: true }).fill("jo@example.com");
  const release = await holdAnswers(page);
  await dialog.getByRole("button", { name: "Email me a code" }).click();
  await dialog.getByRole("button", { name: "Forgot password?" }).click();
  const send = dialog.getByRole("button", { name: "Send code" });
  await expect(send).toBeDisabled();
  await release();
  await expect(send).toBeEnabled();
  await expect(dialog.getByRole("heading")).toHaveText("Reset your password");
});

test("signing in with a code is offered only when Clerk has it on", async ({ page }) => {
  const { dialog } = await openDialog(page, "Sign in", { emailCode: false });
  await expect(dialog.getByRole("button", { name: "Forgot password?" })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Email me a code" })).toBeHidden();
});

for (const { way, start } of [
  { way: "a password", start: (dialog: Locator) => dialog.getByLabel("Password", { exact: true }).press("Enter") },
  { way: "an emailed code", start: (dialog: Locator) => dialog.getByRole("button", { name: "Email me a code" }).click() },
  { way: "Google", start: (dialog: Locator) => dialog.getByRole("button", { name: "Continue with Google" }).click() },
  {
    way: "a password reset",
    async start(dialog: Locator) {
      await dialog.getByRole("button", { name: "Forgot password?" }).click();
      await expect(dialog.getByRole("heading")).toHaveText("Reset your password");
      await dialog.getByLabel("Email", { exact: true }).press("Enter");
    },
  },
]) {
  test(`when another tab has signed in, trying ${way} here loads the page again`, async ({ page }) => {
    const { dialog } = await openDialog(page, "Sign in", { google: true });
    await dialog.getByLabel("Email", { exact: true }).fill("jo@example.com");
    await dialog.getByLabel("Password", { exact: true }).fill("right");
    await signInElsewhere(page);
    await Promise.all([page.waitForEvent("load", { timeout: 10_000 }), start(dialog)]);
  });
}

for (const { screen, opener, open } of CODE_SCREENS) {
  test(`the ${screen} screen can send a new code, and says so each time`, async ({ page }) => {
    const { dialog } = await openDialog(page, opener);
    await open(page, dialog);
    const status = dialog.getByRole("status");
    await expect(status).toBeEmpty();
    const heard = await listenTo(status);
    const resend = dialog.getByRole("button", { name: "Send a new code" });
    await resend.press("Enter");
    await expect.poll(heard).toEqual(["Sending…", "Sent."]);
    await expect(resend).toBeFocused();
    await page.keyboard.press("Enter");
    await expect.poll(heard).toEqual(["Sending…", "Sent.", "Sending…", "Sent."]);
    expect(await askedOfClerk(page)).toEqual({ codes: 3 });

    await page.keyboard.press("Enter");
    await expect(dialog.getByRole("alert").last()).toHaveText(REFUSED.tooMany);
    await expect(status).toBeEmpty();
  });
}

for (const { screen, opener, open } of CODE_SCREENS) {
  test(`the ${screen} screen goes on when the connection dropped after the code worked`, async ({ page }) => {
    const { dialog } = await openDialog(page, opener);
    await open(page, dialog);
    await fillIn(dialog);
    await dropFinish(page);
    await page.keyboard.press("Enter");
    await expect(dialog.getByRole("alert").last()).toHaveText("Couldn't connect. Check your connection and try again.");

    await page.keyboard.press("Enter");
    await expect(dialog).toBeHidden();
  });

  test(`the ${screen} screen loads the page again when another tab has signed in`, async ({ page }) => {
    const { dialog } = await openDialog(page, opener);
    await open(page, dialog);
    await fillIn(dialog);
    await signInElsewhere(page);
    await Promise.all([page.waitForEvent("load", { timeout: 10_000 }), page.keyboard.press("Enter")]);
  });
}
