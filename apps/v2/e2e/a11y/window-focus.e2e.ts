import { expect, test } from "../support/fixtures";
import { PASSWORD } from "../locked/helpers";

test("a window that a click beside it can't close keeps the keyboard", async ({
  browserName,
  page,
  setReply,
  signIn,
}) => {
  const question = `Is my freezer safe? Asked in ${browserName}.`;
  await setReply({ to: question, steps: [{ text: "Yes, at zero degrees." }] });
  await signIn();
  await page.goto("/");
  await page.getByPlaceholder("Ask anything").fill(question);
  await page.getByPlaceholder("Ask anything").press("Enter");
  await expect(page.getByText("Yes, at zero degrees.")).toBeVisible();
  await page.getByPlaceholder("Ask anything").fill("/lock");
  await page.getByRole("menuitem", { name: "Lock this chat" }).click();
  const dialog = page.getByRole("dialog", { name: "Lock this chat" });
  await dialog.getByRole("button", { name: "Set a password" }).click();
  await dialog.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await dialog.getByLabel("Confirm password").fill(PASSWORD);
  await dialog.getByRole("button", { name: "Lock this chat" }).click();
  const download = dialog.getByRole("button", { name: "Download" });
  await download.focus();

  /* The recovery key is shown once, so only the window's own buttons leave. */
  await page.mouse.click(6, page.viewportSize()!.height - 6);
  await expect(download).toBeFocused();
});
