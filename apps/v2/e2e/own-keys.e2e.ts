import type { Page } from "@playwright/test";

import { sendKey } from "./settings/helpers";
import { expect, test } from "./support/fixtures";

/* "Your API keys" in Settings > Models. What each provider says about a key is
   in the key (support/key-providers.ts, and support/model.ts for OpenRouter). */

test.skip(process.env.E2E_OWN_KEYS !== "on", "Needs E2E_OWN_KEYS=on, so that there are keys to save.");

const PROVIDERS = [
  { name: "OpenAI", keys: "https://platform.openai.com/api-keys" },
  { name: "Anthropic", keys: "https://platform.claude.com/keys/api-keys" },
];

const PHONE = { width: 375, height: 700 };

const field = (page: Page, name: string) => page.getByLabel(`${name} API key`);
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const refusal = (page: Page, text: string) => page.getByRole("alert").filter({ hasText: text });

async function open(page: Page, address = "/settings/models") {
  await page.goto(address);
  await expect(page.getByRole("heading", { name: "Your API keys" })).toBeVisible();
}

/** Presses a button from the keyboard. */
async function press(page: Page, name: string) {
  await button(page, name).focus();
  await page.keyboard.press("Enter");
}

/** Types into the box that has the cursor, and sends it. */
async function paste(page: Page, key: string) {
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type(key);
  await page.keyboard.press("Enter");
}

async function expectOpenRouterKeyInFront(page: Page) {
  await expect(field(page, "OpenRouter")).toBeInViewport({ ratio: 0.9 });
  await expect(field(page, "OpenRouter")).toBeFocused();
}

test("the three keys have a row each, in place of Advanced", async ({ page, signIn }) => {
  await signIn();
  await open(page);

  await expect(page.getByRole("button", { name: /^Advanced/ })).toHaveCount(0);
  await expect(page.locator("input[type=password]")).toHaveCount(0);
  for (const { name, keys } of [{ name: "OpenRouter", keys: "https://openrouter.ai/keys" }, ...PROVIDERS]) {
    await expect(button(page, `Add ${name} key`)).toBeVisible();
    await expect(page.getByText(`${name} bills you for what you use.`)).toBeVisible();
    await expect(page.getByRole("link", { name: `${name} keys` })).toHaveAttribute("href", keys);
  }
});

for (const { name } of PROVIDERS) {
  test(`an ${name} key from the first save to Remove, by keyboard`, async ({ page, signIn }) => {
    await signIn();
    await open(page);

    await press(page, `Add ${name} key`);
    await expect(field(page, name)).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(field(page, name)).toBeHidden();
    await expect(button(page, `Add ${name} key`)).toBeFocused();
    await expect(page).toHaveURL("/settings/models");

    await page.keyboard.press("Enter");
    await paste(page, "refused-key-0001");
    await expect(refusal(page, `${name} didn't accept that key.`)).toBeVisible();
    await expect(field(page, name)).toBeFocused();
    await paste(page, "restricted-key-0002");
    await expect(refusal(page, "list models")).toBeVisible();

    await paste(page, "good-key-0003");
    await expect(page.getByText("Ends in 0003 · Working")).toBeVisible();
    await expect(field(page, name)).toBeHidden();
    await expect(button(page, `Replace ${name} key`)).toBeFocused();

    await page.keyboard.press("Enter");
    await paste(page, "outage-key-0004");
    await expect(refusal(page, `Couldn't reach ${name} to check that key, so we kept your current one.`)).toBeVisible();
    await expect(page.getByText("Ends in 0003 · Working")).toBeVisible();
    await paste(page, "good-key-0005");
    await expect(page.getByText("Ends in 0005 · Working")).toBeVisible();
    await expect(button(page, `Replace ${name} key`)).toBeFocused();

    await press(page, `Remove ${name} key`);
    await press(page, "Remove?");
    await expect(button(page, `Add ${name} key`)).toBeFocused();
    await expect(page.getByText("Ends in 0005")).toHaveCount(0);
  });

  test(`an ${name} key saved while the provider is down can be checked again`, async ({ page, signIn }) => {
    await signIn();
    await open(page);

    await button(page, `Add ${name} key`).click();
    await field(page, name).fill(`outage-refused-${crypto.randomUUID()}`);
    await sendKey(page);
    await expect(page.getByText("Not checked yet")).toBeVisible();
    await expect(field(page, name)).toBeVisible();

    await button(page, "Check again").click();
    await expect(page.getByText(`${name} turned this key down`)).toBeVisible();
  });
}

test("a key is still there after a reload", async ({ page, signIn }) => {
  await signIn();
  await open(page);
  await button(page, "Add OpenAI key").click();
  await field(page, "OpenAI").fill("good-key-0001");
  await sendKey(page);
  await expect(page.getByText("Ends in 0001 · Working")).toBeVisible();

  await page.reload();
  await expect(page.getByText("Ends in 0001 · Working")).toBeVisible();
  await expect(button(page, "Add Anthropic key")).toBeVisible();
});

for (const [size, viewport] of [["a computer", { width: 1280, height: 720 }], ["a phone", PHONE]] as const) {
  test.describe(`on ${size}`, () => {
    test.use({ viewport });

    test("the key's address leads to the OpenRouter row", async ({ page, signIn }) => {
      await signIn();
      await open(page, "/settings/models#openrouter-key");
      await expectOpenRouterKeyInFront(page);
    });

    test("the free model note leads to it, more than once", async ({ page, signIn }) => {
      await signIn();
      await open(page);
      for (let visit = 0; visit < 2; visit += 1) {
        await button(page, "Add your key").click();
        await expectOpenRouterKeyInFront(page);
        await page.getByRole("heading", { level: 1 }).click();
      }
    });

    test("the chat's model menu leads to it", async ({ page, signIn }) => {
      await signIn();
      await page.goto("/");
      await button(page, "Choose model").click();
      await button(page, "Add your key for every model").click();
      await expect(page).toHaveURL("/settings/models#openrouter-key");
      await expectOpenRouterKeyInFront(page);
    });
  });
}
