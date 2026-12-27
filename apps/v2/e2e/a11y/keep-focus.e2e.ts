import { api } from "@whirl/backend/convex/_generated/api";

import { interceptConvex } from "../support/convex-traffic";
import { expect, test } from "../support/fixtures";

/* Buttons that turn off after you press them. */

test("a button you press keeps your place while it saves", async ({ page, signIn }) => {
  await signIn();
  await page.goto("/settings/models");
  await page.getByRole("button", { name: "Advanced" }).click();
  const key = page.getByLabel("OpenRouter API key");
  const save = page.getByRole("button", { name: "Save key" });
  await expect(save).toBeDisabled();

  // What OpenRouter says about a key is in the key (support/model.ts).
  await key.fill("refused-key-0001");
  await key.press("Tab");
  await expect(save).toBeFocused();
  await save.press("Enter");
  await expect(page.getByRole("alert").filter({ hasText: "OpenRouter didn't accept that key." })).toBeVisible();
  await expect(save).toBeFocused();
});

test("a button can't be pressed again while it saves, or by holding Enter down", async ({ page, signIn }) => {
  const createInvite = api.membership.invites.create;
  const convex = await interceptConvex(page);
  await signIn();
  convex.hold(createInvite);
  await page.goto("/settings/members");
  const form = page.getByRole("form", { name: "Invite someone" });
  await form.getByLabel("Email").fill("dee@example.com");
  await form.getByRole("button", { name: "Create invite link" }).focus();

  await page.keyboard.down("Enter");
  const saving = form.getByRole("button", { name: "Creating" });
  await expect(saving).toBeFocused();
  await page.keyboard.press("Space");
  // What a screen reader sends when it presses something.
  await saving.dispatchEvent("click");
  convex.release(createInvite);
  const link = page.getByLabel("Invite link");
  await expect(link).toHaveValue(/\/invite\/[\w-]+$/);

  // The key is still down, so this is the browser repeating it.
  await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  await expect(form.getByRole("alert")).toBeHidden();
  await expect(link).toBeVisible();
  expect(convex.sent(createInvite)).toHaveLength(1);
});

test("a button that turns off keeps your place, and Escape still leaves the page", async ({ page, signIn }) => {
  await signIn();
  await page.goto("/settings");
  await page.getByRole("radio", { name: "Ocean" }).click();
  const reset = page.getByRole("button", { name: "Reset" });
  await reset.press("Enter");
  await expect(reset).toBeDisabled();
  await expect(reset).toBeFocused();

  await page.keyboard.press("Escape");
  await expect(page.getByRole("heading", { level: 1, name: "Preferences" })).toBeHidden();
});
