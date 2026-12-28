import type { Page } from "@playwright/test";

import { expect, test } from "../support/fixtures";

const SIZES = {
  computer: { viewport: { width: 1280, height: 800 } },
  phone: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
};

const long = (word: string) => Array.from({ length: 120 }, (_, i) => `${word}${i + 1}`).join(" ");

/** A long reply that is on its way for long enough to see where the page went. */
const slow = (text: string) => ({ wait: 3000, text });

/** Whether a line of the chat can be read: below the top of the chat and
 *  above the message box. */
async function onScreen(page: Page, text: string) {
  const line = await page.getByText(text, { exact: true }).last().boundingBox();
  const chat = await page.locator('[data-slot="message-scroller-viewport"]').boundingBox();
  const box = await page.getByPlaceholder("Ask anything").boundingBox();
  return Boolean(line && chat && box && line.y >= chat.y && line.y + line.height <= box.y);
}

/** While a reply is being written, the page is at the question it answers. */
async function staysAt(page: Page, question: string) {
  await expect(page.getByRole("button", { name: "Stop generating" })).toBeVisible();
  await page.waitForTimeout(1000);
  await expect.poll(() => onScreen(page, question)).toBe(true);
}

/** The reply has ended, and the page is still with it: a long one leaves its
 *  question or its last line on screen, whichever the chat is showing. */
async function endsWith(page: Page, question: string, lastLine: string) {
  await expect(page.getByText(lastLine, { exact: true })).toBeAttached();
  await expect(page.getByRole("button", { name: "Stop generating" })).toBeHidden();
  await expect.poll(async () => (await onScreen(page, question)) || (await onScreen(page, lastLine))).toBe(true);
}

for (const [size, device] of Object.entries(SIZES)) {
  test.describe(size, () => {
    test.use(device);

    test("a reply written again in a long chat is written where you are, not out of sight", async ({ page, signIn, setReply }, { project }) => {
      test.slow();
      const question = (n: number) => `Question ${n} about the ice machine, ${project.name} ${size}`;
      await signIn();
      await page.goto("/");
      for (const n of [1, 2, 3, 4]) {
        await setReply({ to: question(n), title: "Ice machine", steps: [slow(`${long("word")} **end ${n}**`)] });
        await page.getByPlaceholder("Ask anything").fill(question(n));
        await page.getByRole("button", { name: "Send message" }).click();
        await staysAt(page, question(n));
        await endsWith(page, question(n), `end ${n}`);
      }

      /* A chat opened again hasn't scrolled to any of its questions yet. */
      await page.reload();
      await expect(page.getByText("end 4", { exact: true })).toBeVisible();

      for (const time of ["second", "third"]) {
        await setReply({ to: question(4), steps: [slow(`${long("again")} **${time} end**`)] });
        await page.getByRole("button", { name: "Retry message" }).last().click();
        await staysAt(page, question(4));
        await endsWith(page, question(4), `${time} end`);
      }

      const edited = `Changed question, ${project.name} ${size}`;
      await setReply({ to: edited, steps: [slow(`${long("changed")} **last end**`)] });
      await page.getByText(question(4), { exact: true }).hover();
      await page.getByRole("button", { name: "Edit message" }).last().click();
      await page.getByRole("textbox", { name: "Edit message" }).fill(edited);
      await page.getByRole("button", { name: "Save and resend" }).click();
      await staysAt(page, edited);
      await endsWith(page, edited, "last end");

      /* An older reply can be written again too, with the later turns left alone. */
      await setReply({ to: question(1), steps: [slow(`**new start** ${long("older")}`)] });
      await page.getByRole("button", { name: "Retry message" }).first().click();
      await staysAt(page, question(1));
      await expect(page.getByText("new start", { exact: true })).toBeAttached();
      await expect(page.getByRole("button", { name: "Stop generating" })).toBeHidden();
      await expect(page.getByText("last end", { exact: true })).toBeAttached();
      await expect.poll(() => onScreen(page, "new start")).toBe(true);
    });
  });
}
