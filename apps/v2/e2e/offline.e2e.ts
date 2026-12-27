import { expect, test } from "./support/fixtures";

test("the No connection page gives way to the app once the app answers", async ({ page }) => {
  /* What public/sw.js shows while the network is gone. */
  let connected = false;
  await page.route("**/about", (route) =>
    connected ? route.continue() : route.fulfill({ path: "public/offline.html" }),
  );
  await page.route("**/offline.html", (route) => (connected ? route.continue() : route.abort()));
  await page.goto("/about");
  const noConnection = page.getByRole("heading", { name: "No connection" });
  await expect(noConnection).toBeVisible();

  /* A device often says it's online before the connection works. */
  await page.evaluate(() => dispatchEvent(new Event("online")));
  await page.waitForTimeout(1000);
  await expect(noConnection).toBeVisible();

  connected = true;
  await expect(noConnection).toBeHidden();
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
});
