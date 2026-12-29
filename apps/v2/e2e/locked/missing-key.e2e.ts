import { expect, test } from "../support/fixtures";
import { lockChat, sendLocked } from "./helpers";
import { sendKey } from "../settings/helpers";

test("a locked chat without a key leads to Settings, and tries again once there is one", async ({
  browserName,
  page,
  setReply,
  signIn,
}) => {
  const first = `Is my ice machine safe? Asked in ${browserName}.`;
  const second = `How often do I clean it? Asked in ${browserName}.`;
  await setReply({ to: first, title: "Ice machine", steps: [{ text: "Yes, once it has been cleaned." }] });
  await setReply({ to: second, steps: [{ text: "Every six months." }] });
  await signIn();
  await page.goto("/");
  await page.getByPlaceholder("Ask anything").fill(first);
  await page.getByPlaceholder("Ask anything").press("Enter");
  await expect(page.getByText("Yes, once it has been cleaned.")).toBeVisible();
  await lockChat(page);
  await sendLocked(page, second);

  const chat = page.getByRole("log");
  await expect(chat.getByText("Locked chats need your own OpenRouter key.")).toBeVisible();
  await expect(chat.getByText("Something went wrong.")).toHaveCount(0);
  await expect(chat.getByRole("button", { name: "Try again" })).toHaveCount(0);

  await chat.getByRole("button", { name: "Open Settings" }).click();
  await page.getByLabel("OpenRouter API key").fill(`made-up-key-${browserName}`);
  await sendKey(page);
  await expect(page.getByText(/^Ends in .* · Working/)).toBeVisible();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await page.getByRole("button", { name: "Locked chat, open Ice machine" }).click();

  await chat.getByRole("button", { name: "Try again" }).click();
  await expect(chat.getByText("Every six months.")).toBeVisible();
});
