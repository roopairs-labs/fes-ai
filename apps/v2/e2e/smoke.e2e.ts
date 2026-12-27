import { expect, test } from "@playwright/test";

/* The scaffold's own proof, one per browser engine: the production build
   serves a public page with no real keys and no backend, and the page
   comes alive (the nav marks the current page from client state). */
test("a public page renders and navigates client-side", async ({ page }) => {
  await page.goto("/about");
  await expect(
    page.getByRole("heading", {
      level: 1,
      name: "A thinking partner, not a replacement.",
    }),
  ).toBeVisible();

  const nav = page.getByRole("navigation", { name: "About FES AI" });
  await nav.getByRole("link", { name: "Features" }).click();

  await expect(page).toHaveURL(/\/about\/features$/);
  await expect(nav.getByRole("link", { name: "Features" })).toHaveAttribute(
    "aria-current",
    "page",
  );
});
