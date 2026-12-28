import { expect, test } from "./support/fixtures";
const SIZES = {
  desktop: { viewport: { width: 1280, height: 800 } },
  phone: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
};
for (const [size, device] of Object.entries(SIZES)) {
  for (const colorScheme of ["light", "dark"] as const) {
    test.describe(size + colorScheme, () => {
      test.use({ ...device, colorScheme });
      test("shots", async ({ page, signIn }) => {
        await signIn({ seat: "none", firstName: "Dana", lastName: "Ortiz" });
        await page.goto("/");
        await page.getByRole("button", { name: "Request access" }).click();
        await expect(page.getByRole("heading", { name: "Request received" })).toBeVisible();
        await page.waitForTimeout(800);
        await page.screenshot({ path: `${process.env.HOME}/.capy/work/${process.env.SHOT}-${size}-${colorScheme}.png` });
      });
    });
  }
}
