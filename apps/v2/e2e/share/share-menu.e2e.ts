import { expect, test } from "../support/fixtures";

test("a chat can be shared with the keyboard, and the shared page is headed by its name", async ({
  browserName,
  page,
  setReply,
  signIn,
}) => {
  const question = `Which gasket fits our walk-in cooler? Asked in ${browserName}.`;
  await setReply({ to: question, title: "Cooler gasket", steps: [{ text: "Check the model on its rating plate." }] });
  await signIn();
  await page.goto("/");
  await page.getByPlaceholder("Ask anything").fill(question);
  await page.getByPlaceholder("Ask anything").press("Enter");
  await expect(page.getByText("Check the model on its rating plate.")).toBeVisible();

  await page.getByRole("button", { name: "Share this conversation" }).press("Enter");
  const menu = page.getByRole("dialog", { name: "Share this conversation" });
  await expect(menu.getByRole("status")).toBeEmpty();
  await menu.getByRole("button", { name: "Create link" }).press("Enter");
  await expect(menu.getByRole("button", { name: "Copy share link" })).toBeFocused();
  await expect(menu.getByRole("status")).toHaveText("Link created");

  const link = await menu.getByRole("link", { name: "Open" }).getAttribute("href");
  await page.goto(link!);
  await expect(page.getByRole("heading", { level: 1, name: "Cooler gasket" })).toBeVisible();
});
