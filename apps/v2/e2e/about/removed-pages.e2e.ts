import { expect, test } from "@playwright/test";

import { visitSignedOut } from "../support/signed-out";

/* The Token Arcade and Platinum came with the template and are gone.
   Bookmarks, search results and old emails still use their addresses. */
const REMOVED = [
  { from: "/about/slots", to: "/about" },
  { from: "/platinum", to: "/pricing" },
];

for (const { from, to } of REMOVED) {
  test(`${from} goes to ${to}`, async ({ page }) => {
    await visitSignedOut(page);
    await page.goto(from);

    await expect(page).toHaveURL(to);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    /* A page that breaks still arrives whole from the server first, and only
       turns into the error page once its data is refused. */
    await page.waitForLoadState("networkidle");
    await expect(page.getByText("Something went wrong")).toHaveCount(0);
  });
}

test("no link in the about menu points at a removed page", async ({
  page,
  request,
}) => {
  await visitSignedOut(page);
  await page.goto("/about");

  const links = page
    .getByRole("navigation", { name: "About FES AI" })
    .locator('a[href^="/"]');
  await expect(links.first()).toBeVisible();
  const addresses = await links.evaluateAll((all) =>
    all.map((link) => link.getAttribute("href") ?? ""),
  );

  for (const address of new Set(addresses)) {
    const answer = await request.get(address, { maxRedirects: 0 });
    expect(answer.status(), address).toBe(200);
  }
});
