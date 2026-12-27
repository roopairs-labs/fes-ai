import { expect, test } from "./support/fixtures";

test("someone finds Limble, connects it with keys and disconnects it", async ({ page, signIn }) => {
  await signIn();
  await page.goto("/integrations");

  await page.getByRole("searchbox", { name: "Search integrations" }).fill("limble");
  const card = page.getByRole("article");
  await expect(card).toHaveCount(1);
  await card.getByRole("button", { name: "Connect Limble" }).click();

  const keys = page.getByRole("dialog", { name: "Connect Limble" });
  await keys.getByLabel("Client ID").fill("an-id");
  await keys.getByLabel("Client Secret").fill("a-secret");
  await keys.getByRole("button", { name: "Connect" }).click();
  await expect(card.getByText("Connected just now")).toBeVisible();

  await card.getByRole("button", { name: "Actions for Limble" }).click();
  await page.getByRole("menuitem", { name: "Disconnect" }).click();
  await page.getByRole("dialog", { name: "Disconnect Limble?" }).getByRole("button", { name: "Disconnect" }).click();
  await expect(card.getByRole("button", { name: "Connect Limble" })).toBeVisible();
});

/* The search window stays in the page while it is closed. */
test("Escape closes what is open, then leaves the page", async ({ page, signIn }) => {
  await signIn();
  await page.goto("/integrations");

  await page.getByRole("button", { name: "Connect Limble" }).click();
  const keys = page.getByRole("dialog", { name: "Connect Limble" });
  await expect(keys).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(keys).toHaveCount(0);
  await expect(page).toHaveURL("/integrations");

  await page.keyboard.press("Escape");
  await expect(page).toHaveURL("/");
});
