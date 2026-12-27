import { expect, test, type Page, type Route } from "@playwright/test";

/* What draws a chat's messages is not in the first load (lib/on-demand.ts).
   /debug shows the real transcript with made-up messages, so these need no
   sign-in and no backend. If one is running, it stays silent here: it would
   refuse a signed-out visitor's queries and take the page down. */

const FIRST_MESSAGE = "Give me the full markdown tour";

test.beforeEach(({ page }) => page.routeWebSocket(/\/sync$/, () => {}));

/** Hands `handle` every script and stylesheet the page asks for later than
 *  its own HTML does. */
async function onLateCode(page: Page, handle: (route: Route) => Promise<void>) {
  const html = await (await page.request.get("/debug")).text();
  await page.route("**/_next/static/**", (route) =>
    html.includes(new URL(route.request().url()).pathname) ? route.continue() : handle(route),
  );
}

test("a chat waits behind one spinner for the code that draws it", async ({ page }) => {
  let arrive = () => {};
  const arrival = new Promise<void>((resolve) => (arrive = resolve));
  await onLateCode(page, async (route) => {
    await arrival;
    await route.continue();
  });

  // Held code can hold up the page's load event, which goto waits for.
  await page.goto("/debug", { waitUntil: "commit" });
  const spinner = page.locator(".animate-spin");
  await expect(spinner).toHaveCount(1);
  arrive();
  await expect(page.getByText(FIRST_MESSAGE)).toBeVisible();
  await expect(spinner).toHaveCount(0);
});

test("code that can't load ends in a way back, not an endless spinner", async ({ page }) => {
  let missing = true;
  await onLateCode(page, (route) => (missing ? route.abort() : route.continue()));

  await page.goto("/debug");
  await expect(page.getByText("Something went wrong loading this page.")).toBeVisible();
  missing = false;
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByText(FIRST_MESSAGE)).toBeVisible();
});
