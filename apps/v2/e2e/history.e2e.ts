import type { Page } from "@playwright/test";

import { expect, test } from "./support/fixtures";

const nameBox = (page: Page) => page.getByRole("button", { name: /Dana Ortiz/ }).filter({ visible: true });

for (const { screen, width, height } of [
  { screen: "a computer", width: 1280, height: 800 },
  { screen: "a phone", width: 390, height: 844 },
]) {
  test(`History shows your name box once on ${screen}, and it opens the menu`, async ({ page, signIn }) => {
    await page.setViewportSize({ width, height });
    await signIn({ firstName: "Dana", lastName: "Ortiz" });
    await page.goto("/history");
    await expect(page.getByRole("heading", { level: 1, name: "History" })).toBeVisible();
    await expect(nameBox(page)).toHaveCount(1);

    await nameBox(page).click();
    await expect(page.getByRole("menuitem", { name: "Log out" })).toBeVisible();
  });
}
