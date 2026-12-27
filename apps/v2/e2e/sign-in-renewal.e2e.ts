import { expect, test } from "./support/fixtures";

/* Convex renews the sign-in shortly before it runs out. When Clerk can't be
   reached at that moment, the person must not end up signed out. */
test("a sign-in that can't be renewed for a while is kept", async ({ page, signIn }) => {
  const TOKEN = "**/token?*";
  const app = page.getByPlaceholder("Ask anything").first();
  await page.clock.install();
  /* The tokens here are only new once a second, and Convex stops renewing when
     it gets the same one twice. */
  await page.route(TOKEN, async (route) => {
    await new Promise((done) => setTimeout(done, 1_000));
    await route.continue();
  });
  await signIn({});
  await page.goto("/");
  await expect(app).toBeVisible();

  let failed = 0;
  await page.route(TOKEN, async (route) => {
    await route.abort();
    failed += 1;
  });
  await expect(async () => {
    await page.clock.fastForward("01:00:00");
    expect(failed).toBeGreaterThan(0);
  }).toPass();

  const renewed = page.waitForResponse(TOKEN);
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await renewed;
  await expect(app).toBeVisible();
});
