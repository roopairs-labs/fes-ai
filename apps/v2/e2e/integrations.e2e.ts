import type { Page } from "@playwright/test";

import { expect, test } from "./support/fixtures";

async function connectLimble(page: Page) {
  await page.getByRole("button", { name: "Connect Limble" }).click();
  const keys = page.getByRole("dialog", { name: "Connect Limble" });
  await keys.getByLabel("Client ID").fill("an-id");
  await keys.getByLabel("Client Secret").fill("a-secret");
  await keys.getByRole("button", { name: "Connect" }).click();
  await expect(page.getByRole("article").getByText("Connected just now")).toBeVisible();
}

test("someone finds Limble, connects it with keys and disconnects it", async ({ page, signIn }) => {
  await signIn();
  await page.goto("/integrations");

  await page.getByRole("searchbox", { name: "Search integrations" }).fill("limble");
  const card = page.getByRole("article");
  await expect(card).toHaveCount(1);
  await connectLimble(page);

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

test("a connected app can be tagged in a chat", async ({ page, signIn }) => {
  await signIn();
  await page.goto("/integrations");
  await connectLimble(page);

  await page.goto("/");
  const message = page.getByPlaceholder("Ask anything");
  const limble = page.getByRole("menuitem", { name: "Limble" });
  /* Too low for the whole list to fit above the message box. */
  await page.setViewportSize({ width: 1280, height: 560 });
  await message.pressSequentially("@");
  await expect(limble).toBeInViewport({ ratio: 1 });
  await message.pressSequentially("lim");
  await limble.click();
  await expect(message).toHaveValue("@Limble ");

  await page
    .getByRole("button", { name: "Attach files, dictate, or mention an integration" })
    .click();
  await page.getByRole("menuitem", { name: "Integrations" }).click();
  await limble.click();
  await expect(message).toHaveValue("@Limble @Limble ");
});
