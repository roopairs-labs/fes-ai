import type { Request } from "@playwright/test";

import { expect, test } from "./support/fixtures";

/* The pages in the menu load in an idle moment, before anyone opens one
   (components/app-shell.tsx). */

test("a page opened for the first time is there at once, without a spinner", async ({ page, signIn }) => {
  const loading = new Set<Request>();
  page.on("request", (request) => request.resourceType() === "script" && loading.add(request));
  page.on("requestfinished", (request) => loading.delete(request));
  await signIn();
  await page.goto("/");
  const orders = page.getByRole("button", { name: "Orders", exact: true });
  await expect(orders).toBeVisible();
  // Idle work runs in the order it was asked for, so the pages' comes first.
  // WebKit 26.5 has no idle callback, and there the app waits two seconds instead.
  await page.evaluate(
    () => new Promise((resolve) => (typeof requestIdleCallback === "function" ? requestIdleCallback(resolve) : setTimeout(resolve, 2500))),
  );
  await expect.poll(() => loading.size).toBe(0);

  const firstShown = await orders.evaluate((button: HTMLElement) => {
    const face = document.querySelector('main [data-page-id="2"]')!;
    const shown = new Promise((resolve) => {
      new MutationObserver(() => resolve(face.textContent)).observe(face, { childList: true });
    });
    button.click();
    return shown;
  });
  expect(firstShown).toContain("Purchase requests for your team");
});
