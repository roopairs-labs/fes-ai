import { SETTINGS_SECTIONS, settingsPath } from "../lib/settings-sections";
import { expect, test } from "./support/fixtures";

const PUBLIC = [
  "/about",
  "/about/about",
  "/about/developers",
  "/about/features",
  "/about/pricing",
  "/connect",
  "/pricing",
];

const SIGNED_IN = [
  "/",
  "/agents",
  "/history",
  "/integrations",
  "/orders",
  "/requests",
  "/team",
  /* Memory is off, as in production, and its page shows an error for that. */
  ...SETTINGS_SECTIONS.filter((section) => section !== "memory").map(settingsPath),
];

/** WebKit logs this for a key in the viewport tag that only Chromium reads. */
const HARMLESS = 'Viewport argument key "interactive-widget" not recognized and ignored.';

for (const { who, paths } of [
  { who: "a visitor", paths: PUBLIC },
  { who: "an owner", paths: SIGNED_IN },
]) {
  for (const path of paths) {
    test(`${path} opens for ${who}`, async ({ page, signIn }) => {
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("console", (message) => {
        if (message.type() === "error" && message.text() !== HARMLESS) errors.push(message.text());
      });
      if (who === "an owner") await signIn();

      await page.goto(path);

      await expect(page.getByRole("heading").filter({ visible: true }).first()).toBeVisible();
      await page.waitForLoadState("networkidle");
      expect(errors).toEqual([]);
    });
  }
}
