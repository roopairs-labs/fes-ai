import type { Page } from "@playwright/test";

import { expect, test } from "../support/fixtures";

/* One agent open in two tabs: the later save doesn't undo the earlier one. */

const SIZES = {
  desktop: { viewport: { width: 1280, height: 800 } },
  phone: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
};
const REFUSAL = "This agent changed since you opened it. Open it again to see the latest.";
const FIRST = "Ask which store first. Then check the warranty date.";
const SECOND = "Start with the walk-in, then the fryers.";

const form = (page: Page) => page.getByRole("dialog", { name: /^(New agent|Edit Cooler Desk)$/ });
const instructions = (page: Page) => form(page).getByPlaceholder(/^e\.g\. Help our kitchen/);
const press = (page: Page, name: string) => form(page).getByRole("button", { name }).click();
const edit = (page: Page) => page.getByRole("button", { name: "Edit Cooler Desk" }).click();

for (const [size, device] of Object.entries(SIZES)) {
  test.describe(size, () => {
    test.use(device);

    test("a save from the tab that's behind is refused, and keeps what was typed", async ({ page, context, signIn }) => {
      await signIn();
      await page.goto("/agents");
      await page.getByRole("button", { name: "New agent" }).click();
      await form(page).getByPlaceholder("Walk-in Cooler Helper").fill("Cooler Desk");
      await instructions(page).fill("Ask first.");
      await press(page, "Create agent");
      await expect(form(page)).toHaveCount(0);

      const behind = await context.newPage();
      await behind.goto("/agents");
      await edit(behind);
      await expect(instructions(behind)).toHaveValue("Ask first.");

      await edit(page);
      await instructions(page).fill(FIRST);
      await press(page, "Save");
      await expect(form(page)).toHaveCount(0);

      await instructions(behind).fill(SECOND);
      await press(behind, "Save");
      const refusal = behind.getByText(REFUSAL);
      await expect(refusal).toBeInViewport({ ratio: 1 });
      /* A click only goes through when nothing is in front of the words. */
      await refusal.click({ trial: true });
      await expect(instructions(behind)).toHaveValue(SECOND);

      /* Opened again, it has the first tab's words, and saves. */
      await press(behind, "Cancel");
      await edit(behind);
      await expect(instructions(behind)).toHaveValue(FIRST);
      await instructions(behind).fill(`${FIRST} ${SECOND}`);
      await press(behind, "Save");
      await expect(form(behind)).toHaveCount(0);
      await edit(page);
      await expect(instructions(page)).toHaveValue(`${FIRST} ${SECOND}`);
    });
  });
}
