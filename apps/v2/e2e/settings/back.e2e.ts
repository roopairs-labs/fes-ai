import { expect, test } from "../support/fixtures";

test("leaving Settings goes back to the chat it was opened from", async ({ browserName, page, setReply, signIn }) => {
  const question = `How often do I clean the hood? Asked in ${browserName}.`;
  await setReply({ to: question, title: "Hood cleaning", steps: [{ text: "Every three months." }] });
  await signIn();
  await page.goto("/");
  const messageBox = page.getByPlaceholder("Ask anything");
  await messageBox.fill(question);
  await messageBox.press("Enter");
  const answer = page.getByText("Every three months.");
  await expect(answer).toBeVisible();
  await expect(page).toHaveURL(/\/thread\//);
  const chat = page.url();
  await messageBox.fill("And the filters?");

  const openSettings = async () => {
    await page.getByRole("button", { name: /Sam Rivera/ }).click();
    await page.getByRole("menuitem", { name: "Settings" }).click();
    await expect(page).toHaveURL("/settings");
    /* While the menu is still closing, Escape is the menu's. */
    await expect(page.getByRole("menu")).toHaveCount(0);
    /* Settings listens for Escape once it has been drawn, which its sidebar shows. */
    await expect(page.getByRole("button", { name: "Back", exact: true })).toBeVisible();
  };

  await openSettings();
  await page.getByRole("button", { name: "Models", exact: true }).first().click();
  await expect(page).toHaveURL("/settings/models");
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(page).toHaveURL(chat);
  await expect(answer).toBeVisible();
  await expect(messageBox).toHaveValue("And the filters?");

  await openSettings();
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(chat);

  /* Opened by its address, there is no page to go back to. */
  await page.goto("/settings");
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(page).toHaveURL("/");
});
