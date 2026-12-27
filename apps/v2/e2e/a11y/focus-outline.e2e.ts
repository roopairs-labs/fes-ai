import { expect, test } from "@playwright/test";

import { ACCENT_OPTIONS } from "../../lib/accent";
import { visitSignedOut } from "../support/signed-out";

const SURFACES = ["background", "surface", "well", "card", "popover", "sidebar", "accent"];
/** WCAG 1.4.11, for anything that shows where focus is. */
const MIN_CONTRAST = 3;

for (const colorScheme of ["light", "dark"] as const) {
  test.describe(colorScheme, () => {
    test.use({ colorScheme });

    test("the default focus outline stands out in every accent, on every surface", async ({ page }) => {
      await visitSignedOut(page);
      await page.goto("/");
      const tooFaint = await page.evaluate(
        ({ accents, surfaces, min }) => {
          const canvas = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
          /* Painted on a canvas, so the browser does the blending and the
             color conversion. */
          const luminance = (...layers: string[]) => {
            for (const color of layers) {
              canvas.fillStyle = color;
              canvas.fillRect(0, 0, 1, 1);
            }
            const [r, g, b] = [...canvas.getImageData(0, 0, 1, 1).data].map((channel) => {
              const c = channel / 255;
              return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
            });
            return 0.2126 * r + 0.7152 * g + 0.0722 * b;
          };
          return accents.flatMap((accent) => {
            document.documentElement.dataset.accent = accent;
            const style = getComputedStyle(document.body);
            return surfaces.flatMap((surface) => {
              const ground = style.getPropertyValue(`--${surface}`);
              const pair = [luminance(ground), luminance(ground, style.outlineColor)];
              const ratio = (Math.max(...pair) + 0.05) / (Math.min(...pair) + 0.05);
              return ratio < min ? [`${accent} on ${surface}: ${ratio.toFixed(2)}`] : [];
            });
          });
        },
        { accents: ACCENT_OPTIONS.map(({ value }) => value), surfaces: SURFACES, min: MIN_CONTRAST },
      );
      expect(tooFaint).toEqual([]);
    });
  });
}
