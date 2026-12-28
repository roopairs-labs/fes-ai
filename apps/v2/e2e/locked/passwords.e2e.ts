import { expect, test } from "../support/fixtures";
import { lockChat, PASSWORD, pickInChatMenu } from "./helpers";

const DIFFER = "The two passwords are not the same.";

test("a second password that differs is explained, when it is set and when it is changed", async ({
  browserName,
  page,
  setReply,
  signIn,
}) => {
  const question = `Who covers Friday? Asked in ${browserName}.`;
  const title = `Friday shift ${browserName}`;
  await setReply({ to: question, title, steps: [{ text: "Sam does." }] });
  await signIn();
  await page.goto("/");
  const messageBox = page.getByPlaceholder("Ask anything");
  await messageBox.fill(question);
  await messageBox.press("Enter");
  await expect(page.getByText("Sam does.")).toBeVisible();

  await messageBox.fill("/lock");
  await page.getByRole("menuitem", { name: "Lock this chat" }).click();
  const setup = page.getByRole("dialog", { name: "Lock this chat" });
  await setup.getByRole("button", { name: "Set a password" }).click();
  await setup.getByLabel("Password", { exact: true }).fill(PASSWORD);
  const again = setup.getByLabel("Confirm password");

  // Half of it is no mistake yet, unless the person stops there.
  await again.fill(PASSWORD.slice(0, 6));
  await expect(again).toHaveValue(PASSWORD.slice(0, 6));
  await expect(setup.getByText(DIFFER)).toHaveCount(0);
  await again.press("Enter");
  await expect(setup.getByText(DIFFER)).toBeVisible();
  await expect(setup.getByRole("button", { name: "Lock this chat" })).toBeDisabled();
  await again.fill(PASSWORD);
  await expect(setup.getByText(DIFFER)).toHaveCount(0);
  await again.fill(`${PASSWORD}s`);
  await expect(setup.getByText(DIFFER)).toBeVisible();
  await setup.getByRole("button", { name: "Close" }).click();
  await expect(setup).toHaveCount(0);

  await lockChat(page);
  await pickInChatMenu(page, title, "Change password");
  const change = page.getByRole("dialog", { name: "Change this chat's password" });
  await change.getByLabel("New password", { exact: true }).fill("a short order cook");
  await change.getByLabel("Confirm new password").fill("a short order");
  await change.getByLabel("New password", { exact: true }).focus();
  await expect(change.getByText(DIFFER)).toBeVisible();
  await change.getByLabel("Confirm new password").fill("a short order cook");
  await expect(change.getByText(DIFFER)).toHaveCount(0);
  await change.getByRole("button", { name: "Change password" }).click();
  await expect(change.getByText("Password changed")).toBeVisible();
});
