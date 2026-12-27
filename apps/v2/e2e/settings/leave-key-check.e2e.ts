import type { Page } from "@playwright/test";
import { api } from "@whirl/backend/convex/_generated/api";

import { interceptConvex } from "../support/convex-traffic";
import { expect, test } from "../support/fixtures";

/* Leaving Settings before OpenRouter has answered about a key. What it says
   about a key is in the key (support/model.ts). */

const { save, recheck } = api.modelKeys.manage;

const field = (page: Page) => page.getByLabel("OpenRouter API key");
const saveKey = (page: Page) => page.getByRole("button", { name: "Save key" });
const checkAgain = (page: Page) => page.getByRole("button", { name: "Check again" });

const SCREENS = [
  { screen: "a computer", viewport: { width: 1280, height: 720 }, wayOut: "Back" },
  { screen: "a phone", viewport: { width: 390, height: 700 }, wayOut: "Chat" },
];

for (const { screen, viewport, wayOut } of SCREENS) {
  test.describe(`on ${screen}`, () => {
    test.use({ viewport });

    async function leaveSettings(page: Page) {
      await page.getByRole("button", { name: wayOut, exact: true }).click();
      await expect(page.getByPlaceholder("Ask anything")).toBeVisible();
    }

    test("a pop-up says a new key was refused", async ({ page, signIn }) => {
      const convex = await interceptConvex(page);
      await signIn();
      await page.goto("/settings/models#openrouter-key");
      await field(page).fill("refused-key-0001");
      convex.hold(save);
      await saveKey(page).click();
      await leaveSettings(page);

      convex.release(save);
      await expect(page.getByText("OpenRouter didn't accept that key.")).toBeInViewport({ ratio: 1 });
    });

    test("a pop-up says a saved key was refused, unless the card can", async ({ page, signIn }) => {
      const convex = await interceptConvex(page);
      const popUp = page.getByText("OpenRouter turned your key down.");
      await signIn();
      await page.goto("/settings/models#openrouter-key");
      await field(page).fill(`outage-refused-${crypto.randomUUID()}`);
      await saveKey(page).click();
      await expect(page.getByText("Not checked yet")).toBeVisible();
      await checkAgain(page).click();
      await expect(page.getByText("OpenRouter turned this key down")).toBeVisible();
      await expect(checkAgain(page)).toBeEnabled();
      await expect(popUp).toHaveCount(0);

      convex.hold(recheck);
      await checkAgain(page).click();
      await leaveSettings(page);
      convex.release(recheck);
      await expect(popUp).toBeInViewport({ ratio: 1 });
    });
  });
}
