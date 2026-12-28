import type { Page } from "@playwright/test";
import { api } from "@whirl/backend/convex/_generated/api";

import { interceptConvex } from "../support/convex-traffic";
import { expect, test } from "../support/fixtures";

/* Leaving the key card before OpenRouter has answered about a key. The card
   takes a moment to go, and the answer can come during that. What it is, is in
   the key (support/model.ts). */

const { save, recheck } = api.modelKeys.manage;

const COMPUTER = { width: 1280, height: 720 };
const PHONE = { width: 390, height: 700 };
const WAYS_OUT = [
  { way: "Back", screen: COMPUTER, press: "Back" },
  { way: "a phone's Chat tab", screen: PHONE, press: "Chat" },
  { way: "another page in Settings", screen: COMPUTER, press: "Account" },
  { way: "folding up Advanced", screen: COMPUTER, press: /^Advanced/ },
];

const field = (page: Page) => page.getByLabel("OpenRouter API key");
const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: true });
const popUps = (page: Page) => page.getByRole("region", { name: "Notifications" }).getByRole("group");

async function openKey(page: Page, signIn: () => Promise<unknown>) {
  const convex = await interceptConvex(page);
  await signIn();
  await page.goto("/settings/models#openrouter-key");
  return convex;
}

for (const { way, screen, press } of WAYS_OUT) {
  test.describe(`leaving by ${way}`, () => {
    test.use({ viewport: screen });

    test("a new key that's refused as the card goes says so in a pop-up", async ({ page, signIn }) => {
      const convex = await openKey(page, signIn);
      await field(page).fill("refused-key-0001");
      convex.hold(save);
      await button(page, "Save key").click();
      await expect.poll(() => convex.isHeld(save)).toBe(true);

      await button(page, press).click();
      convex.release(save);
      await expect(popUps(page)).toBeInViewport({ ratio: 1 });
      await expect(popUps(page)).toContainText("OpenRouter didn't accept that key.");
    });
  });
}

test("the pop-up doesn't wait for a slow machine to put the card away", async ({ page, signIn }) => {
  await page.clock.install();
  const convex = await openKey(page, signIn);
  await field(page).fill("refused-key-0001");
  convex.hold(save);
  await button(page, "Save key").click();
  await expect.poll(() => convex.isHeld(save)).toBe(true);

  /* Nothing that fades gets any further from here. */
  await page.clock.pauseAt(Date.now() + 10_000);
  await button(page, "Back").click();
  convex.release(save);
  await expect(popUps(page)).toContainText("OpenRouter didn't accept that key.");
  await expect(field(page)).toHaveCount(1);
});

test("a key that was refused while the card was open isn't brought up again after leaving", async ({ page, signIn }) => {
  await openKey(page, signIn);
  await field(page).fill("refused-key-0001");
  await button(page, "Save key").click();
  await expect(page.getByRole("alert").filter({ hasText: "OpenRouter didn't accept that key." })).toBeVisible();
  await button(page, "Back").click();
  await expect(field(page)).toHaveCount(0);
  expect(await popUps(page).count()).toBe(0);
});

test("a new key that's refused once the card has gone says so in a pop-up", async ({ page, signIn }) => {
  const convex = await openKey(page, signIn);
  await field(page).fill("refused-key-0001");
  convex.hold(save);
  await button(page, "Save key").click();
  await button(page, "Back").click();
  await expect(field(page)).toHaveCount(0);

  convex.release(save);
  await expect(popUps(page)).toContainText("OpenRouter didn't accept that key.");
});

test("a connection that drops after a key was saved doesn't say it wasn't", async ({ page, signIn }) => {
  const convex = await openKey(page, signIn);
  await field(page).fill("good-key-0001");
  convex.hold(save);
  await button(page, "Save key").click();
  await expect.poll(() => convex.isHeld(save)).toBe(true);
  await button(page, "Back").click();
  await convex.disconnect();

  // Removing the key takes a connection, so by then it's back.
  await page.goBack();
  await button(page, "Remove OpenRouter key").click();
  await button(page, "Remove?").click();
  await expect(button(page, "Save key")).toBeVisible();
  expect(await popUps(page).count()).toBe(0);
});

test("Check again says a key was refused in the card, and in a pop-up only if the card goes", async ({ page, signIn }) => {
  const convex = await openKey(page, signIn);
  await field(page).fill(`outage-refused-${crypto.randomUUID()}`);
  await button(page, "Save key").click();
  await expect(page.getByText("Not checked yet")).toBeVisible();
  await button(page, "Check again").click();
  await expect(page.getByText("OpenRouter turned this key down")).toBeVisible();
  await expect(button(page, "Check again")).toBeEnabled();
  expect(await popUps(page).count()).toBe(0);

  convex.hold(recheck);
  await button(page, "Check again").click();
  await expect.poll(() => convex.isHeld(recheck)).toBe(true);
  await button(page, "Back").click();
  convex.release(recheck);
  await expect(popUps(page)).toContainText("OpenRouter turned your key down.");
});

test("back at the card before Check again has its answer, only the card says it", async ({ page, signIn }) => {
  const convex = await openKey(page, signIn);
  await field(page).fill(`outage-refused-${crypto.randomUUID()}`);
  await button(page, "Save key").click();
  await expect(page.getByText("Not checked yet")).toBeVisible();

  convex.hold(recheck);
  await button(page, "Check again").click();
  await expect.poll(() => convex.isHeld(recheck)).toBe(true);
  await button(page, "Back").click();
  await expect(field(page)).toHaveCount(0);
  await page.goBack();
  await expect(field(page)).toBeVisible();
  convex.release(recheck);
  await expect(page.getByText("OpenRouter turned this key down")).toBeVisible();
  await page.waitForTimeout(500);
  expect(await popUps(page).count()).toBe(0);
});
