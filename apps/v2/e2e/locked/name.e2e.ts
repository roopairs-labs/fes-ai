import { api } from "@whirl/backend/convex/_generated/api";

import { expect, test } from "../support/fixtures";
import { elsewhere } from "../settings/helpers";
import { lockChat, pickInChatMenu, sendLocked } from "./helpers";

test("a new locked chat is named after its first message, for whoever has it open", async ({
  browserName,
  page,
  setReply,
  signIn,
}) => {
  const question = `Why does my fryer smell? ${browserName}`;
  await setReply({ to: question, steps: [{ text: "Old oil, most of the time." }] });
  const person = await signIn();
  const backend = await elsewhere(person);
  await backend.action(api.modelKeys.manage.save, { provider: "openrouter", apiKey: `made-up-key-${browserName}` });
  await page.goto("/");
  await lockChat(page);
  await sendLocked(page, question);
  await expect(page.getByText("Old oil, most of the time.")).toBeVisible();
  await expect(page.getByRole("button", { name: `Actions for ${question}` })).toBeAttached();
  await expect(page).toHaveTitle("Locked chat · FES AI");

  await pickInChatMenu(page, question, "Lock now");
  await expect(page.getByRole("heading", { name: "This chat is locked" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Actions for Locked chat" })).toBeAttached();
  /* The old name fades out of the sidebar first. */
  await expect.poll(() => page.content()).not.toContain("fryer");
});
