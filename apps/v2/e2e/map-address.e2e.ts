import type { Page } from "@playwright/test";

import { expect, test } from "./support/fixtures";

/* The recorded directory gives every company the same profile, so all of them
   are at one address. */
const QUESTION = "Which companies fix fryers near 94539?";
const EMPTY_MAP = {
  version: 8,
  sources: {},
  layers: [{ id: "land", type: "background", paint: { "background-color": "#eceae6" } }],
};

const bubble = (page: Page) => page.getByRole("button", { name: /^\d+ Service Companies close together/ });
const list = (page: Page) => page.getByRole("list", { name: /Service Companies at this spot/ });
const row = (page: Page, number: number) => list(page).getByRole("button", { name: new RegExp(`^${number}\\D`) });
const pin = (page: Page, number: number) => page.getByRole("button", { name: new RegExp(`^${number}\\. .*more at this address`) });
const card = (page: Page, number: number) => page.getByRole("group", { name: new RegExp(`^${number}\\. `) });

test.beforeEach(async ({ page, setReply, signIn }) => {
  await page.route("https://tiles.openfreemap.org/**", (route) => route.fulfill({ json: EMPTY_MAP }));
  /* On a computer the map opens by itself, but only while the reply is still
     going, so the reply doesn't end right after the results. */
  await setReply({
    to: QUESTION,
    steps: [
      { tool: "nearby", input: { zip: "94539" } },
      { wait: 3_000, text: "Start with the closest one." },
    ],
  });
  await signIn();
  await page.goto("/");
  await page.getByPlaceholder("Ask anything").fill(QUESTION);
  await page.getByRole("button", { name: "Send message" }).click();
});

async function pickTheOthers(page: Page) {
  await expect(bubble(page)).toHaveAccessibleName(/^11 /);
  await bubble(page).click();
  await row(page, 2).click();
  await expect(card(page, 2)).toBeVisible();

  await pin(page, 2).click();
  await expect(row(page, 2)).toHaveAttribute("aria-current", "true");
  await row(page, 3).click();
  await expect(card(page, 3)).toBeVisible();
  await expect(card(page, 2)).toHaveCount(0);
}

test.describe("on a computer", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("after a pick, the others at that address can still be picked on the map", async ({ page }) => {
    await pickTheOthers(page);
  });

  test("the keyboard keeps its place in the list, on the card and back on the map", async ({ page }) => {
    await expect(bubble(page)).toHaveAccessibleName(/^11 /);
    await bubble(page).focus();
    await page.keyboard.press("Enter");
    await expect(row(page, 1)).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(list(page)).toHaveCount(0);
    await expect(page.getByRole("complementary", { name: "Map" })).toBeVisible();
    await expect(bubble(page)).toBeFocused();

    await page.keyboard.press("Enter");
    await expect(row(page, 1)).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(card(page, 1)).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: "Clear selection" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(card(page, 1)).toHaveCount(0);
    await expect(bubble(page)).toBeFocused();
  });
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("after a pick, the others at that address can still be picked on the map", async ({ page }) => {
    await page.getByRole("button", { name: "Map", exact: true }).click();
    await pickTheOthers(page);
  });
});
