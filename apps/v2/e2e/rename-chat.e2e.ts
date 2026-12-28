import { expect, test } from "./support/fixtures";

test("a name that arrives while you type another one leaves what you typed", async ({ context, page, setReply, signIn }) => {
  const question = "Why does the ice taste of plastic?";
  const row = (name: string) => page.getByRole("button", { name, exact: true });
  await setReply({ to: question, title: "Ice taste", steps: [{ text: "Change the water filter." }] });
  await signIn();
  await page.goto("/");
  await page.getByPlaceholder("Ask anything").fill(question);
  await page.getByPlaceholder("Ask anything").press("Enter");
  await expect(row("Ice taste")).toBeVisible();

  const other = await context.newPage();
  await other.goto("/");
  const rename = async (tab: typeof page) => {
    await tab.getByRole("button", { name: "Actions for Ice taste" }).press("Enter");
    await tab.getByRole("menuitem", { name: "Rename" }).press("Enter");
    const box = tab.getByRole("dialog", { name: "Rename chat" }).getByPlaceholder("Chat name");
    await expect(box).toHaveValue("Ice taste");
    return box;
  };
  const typing = await rename(page);
  await typing.fill("Line 2 ice machine");
  await (await rename(other)).fill("Water filter");
  await other.keyboard.press("Enter");

  await expect(page.getByText("Water filter", { exact: true }).first()).toBeAttached();
  await expect(typing).toHaveValue("Line 2 ice machine");
  await typing.press("Enter");
  await expect(row("Line 2 ice machine")).toBeVisible();
});
