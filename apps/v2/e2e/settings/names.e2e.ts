import type { Page } from "@playwright/test";

import { expect, test } from "../support/fixtures";
import { OUTSIDE_URL } from "../support/server";
import { clickAway, film, openSection, switchWindows } from "./helpers";

/** Where the Clerk stand-in saves a name. */
const CLERK_NAMES = `${OUTSIDE_URL}/names`;

const firstName = (page: Page) => page.getByLabel("First name");
const lastName = (page: Page) => page.getByLabel("Last name");
const saved = (page: Page) => page.getByRole("status").filter({ hasText: "Saved." });
/** The row at the bottom of the sidebar, which shows the name Clerk has. */
const accountRow = (page: Page, name: string) => page.getByRole("button", { name: new RegExp(name) });

/** Writes in a box the way autofill does, with the cursor somewhere else. */
function autofill(input: HTMLInputElement, text: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

test("a name is saved when you leave its box, with a check mark", async ({ page, signIn }) => {
  await signIn();
  await page.goto("/settings/account");
  await firstName(page).fill(" Dana ");
  await firstName(page).press("Enter");

  await expect(saved(page)).toHaveCount(1);
  await expect(firstName(page)).toHaveValue("Dana");
  await expect(accountRow(page, "Dana Rivera")).toBeVisible();
});

test("switching windows halfway through a name leaves it as typed", async ({ page, signIn }) => {
  await signIn();
  await page.goto("/settings/account");
  await firstName(page).fill("Mary ");
  await switchWindows(firstName(page));
  await expect(accountRow(page, "Mary Rivera")).toBeVisible();

  await page.keyboard.type("Ann");
  await firstName(page).press("Enter");
  await expect(accountRow(page, "Mary Ann Rivera")).toBeVisible();
});

test("a browser that fills in both names saves both", async ({ page, signIn }) => {
  await signIn();
  await page.goto("/settings/account");
  await firstName(page).click();
  await firstName(page).evaluate(autofill, "Dana");
  await lastName(page).evaluate(autofill, "Ortiz");
  await clickAway(page);

  await expect(saved(page)).toHaveCount(2);
  await expect(accountRow(page, "Dana Ortiz")).toBeVisible();
});

test("a refused name says why, and stays in its box", async ({ page, signIn }) => {
  await page.route(CLERK_NAMES, (route) =>
    route.fulfill({ status: 422, json: { errors: [{ longMessage: "Names can't have a # in them." }] } }),
  );
  await signIn();
  await page.goto("/settings/account");
  await lastName(page).fill("Ortiz#");
  await lastName(page).press("Enter");
  const reason = page.getByRole("alert").filter({ hasText: "Names can't have a # in them." });
  await expect(reason).toBeVisible();

  await openSection(page, "Usage");
  await openSection(page, "Account");
  await expect(lastName(page)).toHaveValue("Ortiz#");
  await expect(reason).toBeVisible();

  await page.unroute(CLERK_NAMES);
  await lastName(page).fill("Ortiz");
  await lastName(page).press("Enter");
  await expect(accountRow(page, "Sam Ortiz")).toBeVisible();
  await expect(reason).toBeHidden();
});

test("a second edit during a slow save is saved too", async ({ page, signIn }) => {
  let answer = () => {};
  const answered = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await page.route(CLERK_NAMES, async (route) => {
    await answered;
    await route.continue();
  });
  await signIn();
  await page.goto("/settings/account");
  await lastName(page).fill("Ortega");
  await lastName(page).press("Enter");
  await expect(page.getByRole("status").filter({ hasText: "Saving…" })).toHaveCount(1);
  await lastName(page).fill("Ortiz");
  await lastName(page).press("Enter");
  answer();

  await expect(accountRow(page, "Sam Ortiz")).toBeVisible();
  await expect(lastName(page)).toHaveValue("Ortiz");
});

test("the old name never shows again on the way to the new one", async ({ page, signIn }) => {
  await signIn();
  await page.goto("/settings/account");
  await firstName(page).fill("Dana");
  const states = await film(firstName(page));
  await firstName(page).press("Enter");

  await expect(saved(page)).toHaveCount(1);
  expect(new Set((await states()).map(({ text }) => text))).toEqual(new Set(["Dana"]));
});

test("going back to another section saves the name you're typing", async ({ page, signIn }) => {
  await signIn();
  await page.goto("/settings");
  await openSection(page, "Account");
  await firstName(page).fill("Dana");
  await page.goBack();

  await expect(accountRow(page, "Dana Rivera")).toBeVisible();
  await expect(page).toHaveURL("/settings");
});

test("switching to another app saves the name you're typing", async ({ page, signIn }) => {
  await signIn();
  await page.goto("/settings/account");
  await firstName(page).fill("Dana");
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
  });

  await expect(accountRow(page, "Dana Rivera")).toBeVisible();
  await expect(firstName(page)).toBeFocused();
});
