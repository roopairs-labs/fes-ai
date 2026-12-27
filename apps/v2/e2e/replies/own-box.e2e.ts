import { api } from "@whirl/backend/convex/_generated/api";
import type { Page } from "@playwright/test";
import { getFunctionName } from "convex/server";

import type { SharedThreadPayload } from "../../lib/thread-transcript";
import { expect, test } from "../support/fixtures";
import { SIGNED_OUT, visitSignedOut } from "../support/signed-out";

const QUESTION = "How much gas does this fryer use?";

/** A shared chat with this answer to the question. */
async function openReply(page: Page, content: string) {
  const messages: SharedThreadPayload["messages"] = [
    { id: "1", role: "user", content: QUESTION, createdAt: 1, artifacts: [], images: [] },
    { id: "2", role: "assistant", content, createdAt: 2, artifacts: [], images: [] },
  ];
  await visitSignedOut(page, {
    [getFunctionName(api.membership.access.me)]: { ...SIGNED_OUT, mode: "public" },
    [getFunctionName(api.threads.getSharedThread)]: { title: "Fryer gas", messages, documents: {}, visualizations: {} },
  });
  await page.goto("/share/own-box");
}

test("a reply stays inside its own space", async ({ page }) => {
  await openReply(page, "About this much: $$\\smash{\\rule{40em}{12em}}$$");
  await expect(page.locator(".katex .rule")).toBeAttached();

  const question = page.getByText(QUESTION);
  const seen = await question.evaluate((element) => {
    const { left, top, width, height } = element.getBoundingClientRect();
    return document.elementFromPoint(left + width / 2, top + height / 2) === element;
  });
  expect(seen).toBe(true);
});

test("a word too long for a phone can be read to its end", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openReply(page, `The part is \`${"A1B2C3D4".repeat(8)}\`.`);
  const endIsSeen = () =>
    page.locator("code").evaluate((word) => {
      word.scrollIntoView({ inline: "end" });
      const { right, top, height } = word.getBoundingClientRect();
      // The middle of its last letter.
      return document.elementFromPoint(right - 11, top + height / 2) === word;
    });
  await expect.poll(endIsSeen).toBe(true);
});
