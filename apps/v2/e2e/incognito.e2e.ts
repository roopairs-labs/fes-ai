import type { Page } from "@playwright/test";

import { expect, test } from "./support/fixtures";
import { onLateCode } from "./support/late-code";

/* An incognito chat lives in its tab alone, so a reload ends it. */

/** On a busy machine, the answer to which chats are open can come late. A
 *  first message waits for it. */
const slowSweeps = (page: Page, delay: number) =>
  page.addInitScript((ms) => {
    const { query } = LockManager.prototype;
    LockManager.prototype.query = async function () {
      const answer = await query.call(this);
      await new Promise((done) => setTimeout(done, ms));
      return answer;
    };
  }, delay);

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

test("a chat started right after going incognito stays", async ({ browserName, page, setReply, signIn }) => {
  const first = `Which gasket fits a True T-49F? Asked in ${browserName}.`;
  const second = `How do I fit it? Asked in ${browserName}.`;
  await setReply({ to: first, steps: [{ text: "Part 810803 fits it." }] });
  await setReply({ to: second, steps: [{ text: "Press it into the groove, corners first." }] });
  await signIn();
  await slowSweeps(page, 500);
  await page.goto("/");

  await page.getByRole("button", { name: "Go incognito" }).click();
  const messageBox = page.getByPlaceholder("Ask incognito");
  await messageBox.fill(first);
  await messageBox.press("Enter");
  await expect(page.getByText("Part 810803 fits it.")).toBeVisible();

  await messageBox.fill(second);
  await messageBox.press("Enter");
  await expect(page.getByText("Press it into the groove, corners first.")).toBeVisible();
});

test("leaving an incognito chat for a saved one asks first", async ({ browserName, page, setReply, signIn }) => {
  const saved = `Which filter fits my fryer? Asked in ${browserName}.`;
  const secret = `Who should I let go? Asked in ${browserName}.`;
  await setReply({ to: saved, title: "Fryer filter", steps: [{ text: "The 14 inch one fits." }] });
  await setReply({ to: secret, steps: [{ text: "Talk to them first." }] });
  await signIn();
  await page.goto("/");
  await page.getByPlaceholder("Ask anything").fill(saved);
  await page.getByPlaceholder("Ask anything").press("Enter");
  await expect(page.getByText("The 14 inch one fits.")).toBeVisible();
  const menu = page.locator("#app-sidebar");
  const row = await menu.getByText("Fryer filter").boundingBox();

  await menu.getByRole("button", { name: "New", exact: true }).click();
  await page.getByRole("button", { name: "Go incognito" }).click();
  await page.getByPlaceholder("Ask incognito").fill(secret);
  await page.getByPlaceholder("Ask incognito").press("Enter");
  const answer = page.getByText("Talk to them first.");
  await expect(answer).toBeVisible();

  /* The menu is hidden, but a little of it is left at the edge. */
  await expect(menu).toHaveCSS("opacity", "0");
  await page.mouse.click(4, row!.y + row!.height / 2);
  const question = page.getByRole("dialog", { name: "Leave incognito?" });
  await expect(answer).toBeVisible();
  await expect(question).toBeHidden();

  await page.goBack();
  await expect(question).toBeVisible();
  await question.getByRole("button", { name: "Cancel" }).click();
  await expect(question).toBeHidden();
  await expect(answer).toBeVisible();
  await expect(page).toHaveURL("/");

  await page.goBack();
  await question.getByRole("button", { name: "Leave and delete" }).click();
  await expect(page.getByText("The 14 inch one fits.")).toBeVisible();
  await expect(answer).toBeHidden();
  await expect(page).toHaveURL(/\/thread\//);
});

test("leaving asks while the first message is still on its way", async ({ browserName, page, setReply, signIn }) => {
  const saved = `Which bulb fits my oven? Asked in ${browserName}.`;
  const secret = `Can I afford a new oven? Asked in ${browserName}.`;
  await setReply({ to: saved, title: "Oven bulb", steps: [{ text: "A 40 watt one fits." }] });
  await setReply({ to: secret, steps: [{ text: "Look at last month first." }] });
  await signIn();
  await slowSweeps(page, 2500);
  await page.goto("/");
  await page.getByPlaceholder("Ask anything").fill(saved);
  await page.getByPlaceholder("Ask anything").press("Enter");
  await expect(page.getByText("A 40 watt one fits.")).toBeVisible();
  const question = page.getByRole("dialog", { name: "Leave incognito?" });

  const sendAndGoBack = async () => {
    await page.locator("#app-sidebar").getByRole("button", { name: "New", exact: true }).click();
    await page.getByRole("button", { name: "Go incognito" }).click();
    await page.getByPlaceholder("Ask incognito").fill(secret);
    await page.getByPlaceholder("Ask incognito").press("Enter");
    await page.goBack();
    await expect(question).toBeVisible();
  };

  await sendAndGoBack();
  await question.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByText("Look at last month first.")).toBeVisible();

  await page.getByRole("button", { name: "Leave incognito mode" }).click();
  await question.getByRole("button", { name: "Leave and delete" }).click();
  await page.goBack();
  await expect(page.getByText("A 40 watt one fits.")).toBeVisible();

  await sendAndGoBack();
  await question.getByRole("button", { name: "Leave and delete" }).click();
  await expect(page.getByText("A 40 watt one fits.")).toBeVisible();
  await expect(page.getByPlaceholder("Ask anything")).toHaveValue("");
  await expect(page.getByText("Look at last month first.")).toBeHidden();
});

test("leaving asks while the first message waits for a photo", async ({ browserName, page, setReply, signIn }) => {
  const saved = `Which hose fits my sink? Asked in ${browserName}.`;
  const secret = `Who can lend me money? Asked in ${browserName}.`;
  await setReply({ to: saved, title: "Sink hose", steps: [{ text: "The braided one fits." }] });
  await setReply({ to: secret, steps: [{ text: "Start with your own bank." }] });
  let finishUpload = () => {};
  const uploaded = new Promise<void>((resolve) => (finishUpload = resolve));
  let held = true;
  await page.route("**/uploads/file**", async (route) => {
    if (held) await uploaded;
    /* The browser gives up on an upload that was thrown away. */
    await route.continue().catch(() => {});
  });
  await signIn();
  await page.goto("/");
  await page.getByPlaceholder("Ask anything").fill(saved);
  await page.getByPlaceholder("Ask anything").press("Enter");
  await expect(page.getByText("The braided one fits.")).toBeVisible();
  const question = page.getByRole("dialog", { name: "Leave incognito?" });

  const sendWithPhotoAndGoBack = async () => {
    await page.locator("#app-sidebar").getByRole("button", { name: "New", exact: true }).click();
    await page.getByRole("button", { name: "Go incognito" }).click();
    await page.locator("input[type=file]").first().setInputFiles("app/apple-icon.png");
    await page.getByPlaceholder("Ask incognito").fill(secret);
    await page.getByPlaceholder("Ask incognito").press("Enter");
    await page.goBack();
    await expect(question).toBeVisible();
  };

  await sendWithPhotoAndGoBack();
  await question.getByRole("button", { name: "Leave and delete" }).click();
  await expect(page.getByText("The braided one fits.")).toBeVisible();
  const messageBox = page.getByPlaceholder("Ask anything");
  await expect(messageBox).toHaveValue("");
  await expect(page.getByText("apple-icon.png")).toBeHidden();
  await expect(page.getByText(/That didn't send/)).toBeHidden();
  /* The box is ready for the next message. */
  await messageBox.fill("And a new washer?");
  await expect(page.getByRole("button", { name: "Send message" })).toBeEnabled();
  await messageBox.fill("");

  held = true;
  await sendWithPhotoAndGoBack();
  await question.getByRole("button", { name: "Cancel" }).click();
  held = false;
  finishUpload();
  await expect(page.getByText("Start with your own bank.")).toBeVisible();
});
