import type { Page } from "@playwright/test";

import { sendKey } from "./settings/helpers";
import { expect, test } from "./support/fixtures";
import type { Reply, Step } from "./support/model";

/* What a reply makes and keeps in the chat: pages, visuals and pictures. */

const ANSWER = "Here it is.";

async function ask(page: Page, setReply: (reply: Reply) => Promise<void>, question: string, step: Step) {
  await setReply({ to: question, steps: [step, { text: ANSWER }] });
  await page.goto("/");
  await page.getByPlaceholder("Ask anything").fill(question);
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByText(ANSWER)).toBeVisible();
}

test.describe("on a phone", () => {
  test.use({ viewport: { width: 320, height: 700 }, isMobile: true, hasTouch: true });

  test("a page opens itself when it's made, and not when its chat is opened again", async ({ page, setReply, signIn }) => {
    await signIn();
    await ask(page, setReply, "Make me a maintenance page", {
      takes: 3_000,
      tool: "createHtmlPage",
      input: { title: "Maintenance plan", html: "<h1>Plan</h1><p>Clean the coils.</p>" },
    });
    const panel = page.getByRole("dialog");
    await panel.getByRole("button", { name: "Close page" }).click();
    await expect(panel).toBeHidden();

    await page.reload();
    const card = page.getByRole("button", { name: /Maintenance plan.*Open/ });
    await expect(card).toContainText("HTML page");
    await expect(panel).toBeHidden();
    await card.click();
    await expect(panel).toBeVisible();
  });

  test("a picture shows whole, and one that can't load says so", async ({ page, setReply, signIn }) => {
    await signIn();
    /* Pictures need the person's own OpenRouter key. */
    await page.goto("/settings/models");
    await page.getByRole("button", { name: "Advanced" }).click();
    await page.getByLabel("OpenRouter API key").fill("own-key-0001");
    await sendKey(page);
    await expect(page.getByText("Ends in 0001 · Working")).toBeVisible();

    await ask(page, setReply, "Draw me a walk-in cooler", {
      tool: "generateImage",
      input: { prompt: "A walk-in cooler, 1536x1024" },
    });
    const picture = page.getByRole("img", { name: "A walk-in cooler" });
    const shape = () =>
      picture.evaluate((img: HTMLImageElement) => {
        const { width, height } = img.getBoundingClientRect();
        return width / height;
      });
    await expect.poll(shape).toBeCloseTo(1536 / 1024, 1);

    await page.route("**/api/storage/**", (route) => route.abort());
    await page.reload();
    await expect(page.getByText("This picture couldn't load.")).toBeVisible();
    await page.unroute("**/api/storage/**");
    await page.getByRole("button", { name: "Try again" }).click();
    await expect.poll(shape).toBeCloseTo(1536 / 1024, 1);
  });
});

test("a short visual gets a short card", async ({ page, setReply, signIn }) => {
  await signIn();
  await ask(page, setReply, "Show me the hours", {
    tool: "createInlineHtml",
    input: { title: "Hours by unit", html: "<h2>Hours by unit</h2><p>Walk-in 12, reach-in 7.</p>" },
  });
  const frame = page.locator('iframe[title="Hours by unit"]');
  await expect(frame).toBeVisible();
  /* It grows to its height over a few frames, so look once it has stopped. */
  let tall = 0;
  await expect(async () => {
    const before = tall;
    tall = await frame.evaluate((shown) => shown.clientHeight);
    expect(tall).toBe(before);
  }).toPass({ intervals: [500] });
  expect(tall).toBeLessThan(200);
});

test("Copy share link says so when the browser won't copy", async ({ page, setReply, signIn }) => {
  await page.addInitScript(() => {
    navigator.clipboard.writeText = () => Promise.reject(new DOMException("Blocked", "NotAllowedError"));
  });
  await signIn();
  /* The document opens by itself while it's being written. */
  await ask(page, setReply, "Write me a maintenance plan", {
    takes: 3_000,
    tool: "createDocument",
    input: { title: "Maintenance plan", content: "Clean the coils every quarter." },
  });
  await page.getByRole("button", { name: "Copy share link" }).click();
  await expect(page.getByText("Couldn't copy the link.")).toBeVisible();
});
