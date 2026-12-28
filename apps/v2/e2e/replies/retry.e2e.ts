import type { Page } from "@playwright/test";

import { expect, test } from "../support/fixtures";

const SIZES = {
  computer: { viewport: { width: 1280, height: 800 } },
  phone: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
};

const long = (word: string) => Array.from({ length: 120 }, (_, i) => `${word}${i + 1}`).join(" ");

/** Whether a line of the chat can be read: below the top of the chat and
 *  above the message box. */
async function onScreen(page: Page, text: string) {
  const line = await page.getByText(text, { exact: true }).last().boundingBox();
  const chat = await page.locator('[data-slot="message-scroller-viewport"]').boundingBox();
  const box = await page.getByPlaceholder("Ask anything").boundingBox();
  return Boolean(line && chat && box && line.y >= chat.y && line.y + line.height <= box.y);
}

for (const [size, device] of Object.entries(SIZES)) {
  test.describe(size, () => {
    test.use(device);

    test("a reply written again in a long chat is written where you are, not out of sight", async ({ page, signIn, setReply }, { project }) => {
      test.slow();
      const question = (n: number) => `Question ${n} about the ice machine, ${project.name} ${size}`;
      const send = page.getByRole("button", { name: "Send message" });
      const stop = page.getByRole("button", { name: "Stop generating" });
      await signIn();
      await page.goto("/");
      for (const n of [1, 2, 3, 4]) {
        await setReply({ to: question(n), title: "Ice machine", steps: [{ text: `${long("word")} **end ${n}**` }] });
        await page.getByPlaceholder("Ask anything").fill(question(n));
        await send.click();
        await expect(page.getByText(`end ${n}`, { exact: true })).toBeVisible();
        await expect(stop).toBeHidden();
        await expect.poll(() => onScreen(page, question(n))).toBe(true);
      }

      /* A chat opened again hasn't scrolled to any of its questions yet. */
      await page.reload();
      await expect(page.getByText("end 4", { exact: true })).toBeVisible();

      for (const time of ["second", "third"]) {
        await setReply({ to: question(4), steps: [{ wait: 500, text: `${long("again")} **${time} end**` }] });
        await page.getByRole("button", { name: "Retry message" }).last().click();
        await expect(page.getByText(`${time} end`, { exact: true })).toBeAttached();
        await expect(stop).toBeHidden();
        await expect.poll(() => onScreen(page, question(4))).toBe(true);
      }

      /* An older reply can be written again too, with the later turns left alone. */
      await setReply({ to: question(1), steps: [{ wait: 500, text: `**new start** ${long("older")}` }] });
      await page.getByRole("button", { name: "Retry message" }).first().click();
      await expect(page.getByText("new start", { exact: true })).toBeAttached();
      await expect(stop).toBeHidden();
      await expect(page.getByText("third end", { exact: true })).toBeAttached();
      await expect.poll(() => onScreen(page, "new start")).toBe(true);

      const edited = `Changed question, ${project.name} ${size}`;
      await setReply({ to: edited, steps: [{ wait: 500, text: `${long("changed")} **last end**` }] });
      await page.getByText(question(4), { exact: true }).hover();
      await page.getByRole("button", { name: "Edit message" }).last().click();
      await page.getByRole("textbox", { name: "Edit message" }).fill(edited);
      await page.getByRole("button", { name: "Save and resend" }).click();
      await expect(page.getByText("last end", { exact: true })).toBeAttached();
      await expect(stop).toBeHidden();
      await expect.poll(() => onScreen(page, edited)).toBe(true);
    });
  });
}
