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

for (const app of ["MaintainX", "FMX"]) {
  test(`someone who can't reach ${app} is told its name, not an address`, async ({ page, signIn }) => {
    await signIn();
    await page.goto("/integrations");

    await page.getByRole("button", { name: `Connect ${app}` }).click();

    await expect(page.getByText(`Couldn't reach ${app}. Try again in a moment.`)).toBeVisible();
  });
}

async function lockChat(page: Page) {
  await page.getByRole("button", { name: "Set a password" }).click();
  await page.getByLabel("Password", { exact: true }).fill("walk-in cooler");
  await page.getByLabel("Confirm password", { exact: true }).fill("walk-in cooler");
  await page.getByRole("button", { name: "Lock this chat" }).click();
  const recoveryKey = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download" }).click();
  await recoveryKey;
  await page.getByRole("button", { name: "I saved it" }).click();
  await page.getByRole("button", { name: "Continue" }).click();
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

test("a search is read out, and the keyboard keeps its place", async ({ page, signIn }) => {
  await signIn();
  await page.goto("/integrations");

  const search = page.getByRole("searchbox", { name: "Search integrations" });
  const status = page.getByRole("main").getByRole("status");
  await search.fill("limble");
  await expect(status).toHaveText("1 integration matches “limble”.");
  await search.fill("zzz");
  await expect(status).toHaveText("Nothing matching “zzz”.");
  await search.fill("");

  const filters = page.getByRole("group", { name: "Filter integrations" });
  const connected = filters.getByRole("button", { name: "Connected" });
  await connected.press("Enter");
  await expect(connected).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "See all integrations" }).press("Enter");
  await expect(filters.getByRole("button", { name: "All" })).toBeFocused();
});

test("on a tablet, next to the sidebar, an app's name stays on one line", async ({ page, signIn }) => {
  await page.setViewportSize({ width: 768, height: 1024 });
  await signIn();
  await page.goto("/integrations");
  for (const app of ["MaintainX", "ServiceChannel"]) {
    const name = page.getByRole("article").getByText(app, { exact: true });
    await expect(name).toBeVisible();
    const lines = await name.evaluate((element) => {
      const text = document.createRange();
      text.selectNodeContents(element);
      return new Set([...text.getClientRects()].map(({ top }) => Math.round(top))).size;
    });
    expect(lines, app).toBe(1);
  }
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

test("a connected app can be tagged in a chat, but not in a locked one", async ({ page, setReply, signIn }) => {
  await setReply({ to: "Any open tasks?", steps: [{ text: "No open tasks." }] });
  await signIn();
  await page.goto("/integrations");
  await connectLimble(page);

  await page.goto("/");
  const message = page.getByPlaceholder("Ask anything");
  const plus = page.getByRole("button", { name: /^Attach files/ });
  const limble = page.getByRole("menuitem", { name: "Limble" });
  const integrations = page.getByRole("menuitem", { name: "Integrations" });
  /* Too low for the whole list to fit above the message box. */
  await page.setViewportSize({ width: 1280, height: 560 });
  await message.pressSequentially("@");
  await expect(limble).toBeInViewport({ ratio: 1 });
  await message.pressSequentially("lim");
  await limble.click();
  await expect(message).toHaveValue("@Limble ");

  await plus.click();
  await integrations.click();
  await limble.click();
  await expect(message).toHaveValue("@Limble @Limble ");

  await message.pressSequentially("Any open tasks?");
  await message.press("Enter");
  await expect(page.getByText("No open tasks.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Stop generating" })).toBeHidden();
  await message.fill("/lock");
  await page.getByRole("menuitem", { name: "Lock this chat" }).click();
  await lockChat(page);
  await message.pressSequentially("@");
  await expect(page.getByRole("menu", { name: "Composer commands" })).toBeVisible();
  await expect(limble).toHaveCount(0);
  await message.fill("");
  await plus.click();
  await expect(page.getByRole("menuitem", { name: "Attach files" })).toBeVisible();
  await expect(integrations).toHaveCount(0);
});
