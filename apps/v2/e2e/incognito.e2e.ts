import { expect, test } from "./support/fixtures";
import { onLateCode } from "./support/late-code";

/* An incognito chat lives in its tab alone, so a reload ends it. */

test("an incognito chat is still there after its code was missing once", async ({ browserName, page, setReply, signIn }) => {
  const question = `Why does my ice machine leak? Asked in ${browserName}.`;
  await setReply({ to: question, steps: [{ text: "Check the drain line first." }] });
  await signIn();
  let missing = true;
  await onLateCode(page, "/", (route) => (missing ? route.abort() : route.continue()));
  await page.goto("/");

  await page.getByRole("button", { name: "Go incognito" }).click();
  const messageBox = page.getByPlaceholder("Ask incognito");
  await messageBox.fill(question);
  await messageBox.press("Enter");
  await expect(page.getByText("This thread couldn't be loaded.")).toBeVisible();
  // The address is home's already, so there is nowhere to go back to.
  await expect(page.getByRole("button", { name: "Back home" })).toBeHidden();

  missing = false;
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByText(question)).toBeVisible();
});
