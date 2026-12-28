import type { Page } from "@playwright/test";

import { expect, test } from "../support/fixtures";

/* White words on blue, on the pages people see before they sign in. WCAG asks
   for 4.5 to 1 at this size (1.4.3). */

/** The contrast of every shown piece of white text on a blue of its own. */
function whiteOnBlue(page: Page) {
  return page.evaluate(() => {
    const canvas = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
    const rgb = (color: string) => {
      canvas.clearRect(0, 0, 1, 1);
      canvas.fillStyle = color;
      canvas.fillRect(0, 0, 1, 1);
      return [...canvas.getImageData(0, 0, 1, 1).data];
    };
    const light = (channels: number[]) => {
      const [r, g, b] = channels.map((channel) => {
        const part = channel / 255;
        return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    return [...document.querySelectorAll<HTMLElement>("a, button, li")]
      .filter((element) => element.checkVisibility())
      .flatMap((element) => {
        const style = getComputedStyle(element);
        const [r, g, b, alpha] = rgb(style.backgroundColor);
        const isBlue = alpha === 255 && b > 150 && b - r > 100;
        if (!isBlue || Math.min(...rgb(style.color)) < 250) return [];
        return [{ words: element.innerText.trim(), contrast: 1.05 / (light([r, g, b]) + 0.05) }];
      });
  });
}

for (const path of ["/about", "/about/features", "/about/developers", "/connect"]) {
  test(`white words on blue are easy to read on ${path}`, async ({ page }) => {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    const found = await whiteOnBlue(page);
    expect(found.length).toBeGreaterThan(0);
    expect(found.filter(({ contrast }) => contrast < 4.5)).toEqual([]);
  });
}
