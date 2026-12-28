import type { Locator, Page } from "@playwright/test";

import { expect, test } from "../support/fixtures";

const SIZES = {
  computer: { viewport: { width: 1280, height: 800 } },
  phone: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
};

/** How far the end of the reply is above the message box, in pixels. Below
 *  zero while there is no end yet: the finished reply takes the place of the
 *  one that was being written. */
async function roomBelow(page: Page, lastWord: Locator) {
  const word = await lastWord.boundingBox();
  const box = await page.getByPlaceholder("Ask anything").boundingBox();
  return word && box ? Math.round(box.y - (word.y + word.height)) : -1;
}

for (const [size, device] of Object.entries(SIZES)) {
  test.describe(size, () => {
    test.use(device);

    test("a long reply ends with its last line and its buttons above the message box", async ({ page, signIn, setReply }, { project }) => {
      await signIn();
      /* How far the view had come when the reply ended depends on its length. */
      for (const units of [14, 15, 16, 17]) {
        const question = `Which of my ${units} units run warm? ${project.name} ${size}`;
        const list = Array.from({ length: units }, (_, i) => `${i + 1}. Clean the coil on unit ${i + 1}, then check its gasket.`);
        const text = `${list.join("\n")}\n\n| Unit | Temp |\n| --- | --- |\n| Walk-in | 47 F |\n\nStart with **number ${units}**.`;
        await setReply({ to: question, title: "Warm units", steps: [{ text }] });
        await page.goto("/");
        await page.getByPlaceholder("Ask anything").fill(question);
        await page.getByRole("button", { name: "Send message" }).click();
        const lastWord = page.getByText(`number ${units}`, { exact: true });
        await expect(lastWord).toBeVisible();
        await expect.poll(() => roomBelow(page, lastWord)).toBeGreaterThan(30);
      }
    });
  });
}
