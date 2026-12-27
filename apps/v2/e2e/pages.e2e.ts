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
  /* Memory is switched off here, as it is in production. */
  ...SETTINGS_SECTIONS.filter((section) => section !== "memory" && section !== "access-requests").map(settingsPath),
];

/** WebKit logs this for a key in the viewport tag that only Chromium reads. */
const HARMLESS = 'Viewport argument key "interactive-widget" not recognized and ignored.';

for (const { who, paths } of [
  { who: "a visitor", paths: PUBLIC },
  { who: "an owner", paths: SIGNED_IN },
  { who: "our own staff", paths: [settingsPath("access-requests")] },
]) {
  for (const path of paths) {
    test(`${path} opens for ${who}`, async ({ page, signIn }) => {
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("console", (message) => {
        if (message.type() === "error" && message.text() !== HARMLESS) errors.push(message.text());
      });
      if (who === "an owner") await signIn();
      if (who === "our own staff") await signIn({ seat: "platform-admin" });

      await page.goto(path);

      await expect(page.getByRole("heading").filter({ visible: true }).first()).toBeVisible();
      await page.waitForLoadState("networkidle");
      expect(errors).toEqual([]);
    });
  }
}
