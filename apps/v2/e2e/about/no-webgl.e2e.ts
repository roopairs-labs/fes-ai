import { expect, test } from "@playwright/test";

import { visitSignedOut } from "../support/signed-out";

/* Some browsers have no WebGL: an old graphics driver, a remote desktop, a
   setting that blocks it. Only the About page's picture needs it. */
test("the about page opens in a browser without WebGL", async ({ page }) => {
  await page.addInitScript(() => {
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (
      this: HTMLCanvasElement,
      kind: string,
      options?: unknown,
    ) {
      if (!kind.startsWith("webgl")) return getContext.call(this, kind, options);
      document.documentElement.dataset.webgl = "refused";
      return null;
    } as typeof getContext;
  });
  await visitSignedOut(page);
  await page.goto("/about");

  // The picture has asked for WebGL and been refused.
  await expect(page.locator("html[data-webgl=refused]")).toBeAttached();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "Your AI FM for restaurant equipment.",
  );
  const box = page.getByPlaceholder("Ask anything");
  await box.fill("My fryer is cold");
  await expect(box).toHaveValue("My fryer is cold");
});
