import type { Page } from "@playwright/test";

import { expect, test } from "../support/fixtures";
import { holdStill } from "./helpers";

/* Opening the key's form scrolls the page until all of it shows. A press on
   the way there, or one already held when it starts, must still count. */

const advanced = (page: Page) => page.getByRole("button", { name: "Advanced" });
const field = (page: Page) => page.getByLabel("OpenRouter API key");
const save = (page: Page) => page.getByRole("button", { name: "Save key", exact: true });
const getAKey = (page: Page) => page.getByText("Get a key at openrouter.ai/keys");

/** Asks for the key's form again, which scrolls to it. A click from the script,
 *  so it works while the mouse is held down somewhere else. */
const askForKey = (page: Page) =>
  page.getByRole("button", { name: "Add your key" }).evaluate((button: HTMLElement) => button.click());

/** Where Save key is down the page. */
const top = async (page: Page) => (await save(page).boundingBox())!.y;

/** A bare spot at the left edge of the part of the page that scrolls. */
const besideTheCards = (page: Page) =>
  save(page).evaluate((button) => {
    let pane = button.parentElement!;
    while (!["auto", "scroll"].includes(getComputedStyle(pane).overflowY)) pane = pane.parentElement!;
    const { x, y, height } = pane.getBoundingClientRect();
    return { x: x + 4, y: y + height / 2 };
  });

for (const [size, viewport] of Object.entries({
  "on a phone": { width: 390, height: 555 },
  "on a computer": { width: 1280, height: 500 },
})) {
  test.describe(size, () => {
    test.use({ viewport });

    test.beforeEach(async ({ page, signIn }) => {
      await signIn();
      await page.goto("/settings/models");
      /* Cards above Advanced arrive late, and would move it under the test. */
      await holdStill(advanced(page));
      await advanced(page).click();
      await field(page).fill("first-key-0001");
      await holdStill(save(page));
    });

    test("a press on Save key that was held when the page would scroll still counts", async ({ page }) => {
      /* The button stays in view, and what's under it doesn't. */
      await save(page).evaluate((button) => button.scrollIntoView({ block: "end" }));
      await holdStill(save(page));
      await save(page).hover();
      await page.mouse.down();
      await askForKey(page);
      await page.waitForTimeout(700);
      await page.mouse.up();
      await expect(page.getByText("Ends in 0001 · Working")).toBeVisible();
    });

    test("a press while the page is moving stops it there", async ({ page }) => {
      const spot = await besideTheCards(page);
      await page.mouse.move(spot.x, spot.y);
      await page.mouse.wheel(0, -200);
      await holdStill(save(page));
      const from = await top(page);
      await askForKey(page);
      await expect.poll(() => top(page), { intervals: [10] }).toBeLessThan(from);
      await page.mouse.down();
      const pressed = await top(page);
      await page.waitForTimeout(500);
      expect(await top(page)).toBe(pressed);
      await page.mouse.up();
    });

    test("left alone, the page scrolls until the whole form shows", async ({ page }) => {
      await expect(getAKey(page)).toBeInViewport({ ratio: 0.99 });
    });

    test("a link to the key ends on it", async ({ page }) => {
      await page.goto("/");
      await page.goto("/settings/models#openrouter-key");
      await expect(field(page)).toBeInViewport({ ratio: 0.99 });
      await expect(getAKey(page)).toBeInViewport({ ratio: 0.99 });
    });
  });
}
