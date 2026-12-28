import type { Page } from "@playwright/test";

import { api } from "@whirl/backend/convex/_generated/api";

import { elsewhere } from "./settings/helpers";
import { expect, test } from "./support/fixtures";

const archive = { name: "invoices.zip", mimeType: "application/zip", buffer: Buffer.alloc(2000, 7) };
const refusal = "Free reads images, text files, and documents only.";

const send = (page: Page) => page.getByRole("button", { name: "Send message" });
const picker = (page: Page) => page.getByRole("button", { name: "Choose model" });

async function attachArchive(page: Page) {
  await page.getByRole("button", { name: /^Attach files/ }).click();
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("menuitem", { name: "Attach files" }).click();
  await (await chooser).setFiles(archive);
  await expect(page.getByText(archive.name)).toBeVisible();
}

test("on the free messages, a file the free model can't read is refused in the message box", async ({ page, signIn }) => {
  await signIn();
  await page.goto("/");
  await expect(picker(page)).toContainText("Free");

  await attachArchive(page);

  await expect(page.getByText(refusal)).toBeVisible();
  await expect(send(page)).toBeDisabled();
});

test("with their own key, the same file is still taken", async ({ browserName, page, signIn }) => {
  const person = await signIn();
  const backend = await elsewhere(person);
  await backend.action(api.modelKeys.manage.save, { provider: "openrouter", apiKey: `made-up-key-${browserName}` });
  await page.goto("/");
  await expect(picker(page)).toContainText("Auto");

  await attachArchive(page);

  await expect(send(page)).toBeEnabled();
  await expect(page.getByText(refusal)).toBeHidden();
});
