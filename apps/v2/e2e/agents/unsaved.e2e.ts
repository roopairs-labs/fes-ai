import type { Page } from "@playwright/test";

import { expect, test } from "../support/fixtures";

/* The window for making or changing an agent keeps what was typed in it. */

const TEXT = "Ask which store first. Then check the warranty date.";
const PHONE = { width: 390, height: 844 };

const form = (page: Page, name: string) => page.getByRole("dialog", { name });
const instructions = (page: Page, name: string) => form(page, name).getByPlaceholder(/^e\.g\. Help our kitchen/);
/** Beside the window, or under it on a phone. */
const clickBeside = (page: Page) => page.mouse.click(6, page.viewportSize()!.height - 6);

/** What has the focus, if it's on the page and not in a window over it. */
const focusBehind = (page: Page) => page.locator("body > :not([data-base-ui-portal]) :focus");

async function openNew(page: Page) {
  await page.getByRole("button", { name: "New agent" }).click();
  await expect(instructions(page, "New agent")).toBeVisible();
}

for (const width of ["desktop", "phone"] as const) {
  test.describe(width, () => {
    if (width === "phone") test.use({ viewport: PHONE });

    test("Escape or a click beside the window keeps a half-written agent", async ({ page, signIn }) => {
      await signIn();
      await page.goto("/agents");
      await openNew(page);
      await instructions(page, "New agent").fill(TEXT);

      await page.keyboard.press("Escape");
      await clickBeside(page);
      await page.keyboard.press("Escape");
      /* Long enough for the window to have gone. */
      await page.waitForTimeout(500);
      await expect(instructions(page, "New agent")).toHaveValue(TEXT);

      await form(page, "New agent").getByRole("button", { name: "Cancel" }).click();
      await expect(form(page, "New agent")).toHaveCount(0);
    });

    test("after a click beside the window, the keyboard is still in it", async ({ page, signIn }) => {
      await signIn();
      await page.goto("/agents");
      await openNew(page);
      await instructions(page, "New agent").fill(TEXT);
      await clickBeside(page);
      await expect(instructions(page, "New agent")).toBeFocused();
      await page.keyboard.type(" Then call.");
      await expect(instructions(page, "New agent")).toHaveValue(`${TEXT} Then call.`);

      /* More than once around the form, and never to the page behind it. */
      for (let i = 0; i < 25; i++) {
        await page.keyboard.press("Tab");
        await expect(focusBehind(page)).toHaveCount(0);
      }
    });
  });
}

test("the window still closes on Escape or a click beside it with nothing typed", async ({ page, signIn }) => {
  await signIn();
  await page.goto("/agents");
  await openNew(page);
  await page.keyboard.press("Escape");
  await expect(form(page, "New agent")).toHaveCount(0);

  await openNew(page);
  await instructions(page, "New agent").fill(TEXT);
  await instructions(page, "New agent").clear();
  await clickBeside(page);
  await expect(form(page, "New agent")).toHaveCount(0);
});

test("changes to an agent stay too, until they're saved", async ({ page, signIn }) => {
  await signIn();
  await page.goto("/agents");
  await openNew(page);
  await form(page, "New agent").getByPlaceholder("Walk-in Cooler Helper").fill("Cooler Desk");
  await instructions(page, "New agent").fill("Ask which store first.");
  await form(page, "New agent").getByRole("button", { name: "Create agent" }).click();
  await expect(form(page, "New agent")).toHaveCount(0);

  await page.getByRole("button", { name: "Edit Cooler Desk" }).click();
  const edited = instructions(page, "Edit Cooler Desk");
  await edited.fill(TEXT);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(500);
  await expect(edited).toHaveValue(TEXT);

  await form(page, "Edit Cooler Desk").getByRole("button", { name: "Save" }).click();
  await expect(form(page, "Edit Cooler Desk")).toHaveCount(0);
  await page.getByRole("button", { name: "Edit Cooler Desk" }).click();
  await expect(edited).toHaveValue(TEXT);
});
