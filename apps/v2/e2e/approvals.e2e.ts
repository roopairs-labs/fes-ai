import type { Locator } from "@playwright/test";

import { expect, test } from "./support/fixtures";

const NOTES = `The evaporator fan motor seized and the coil iced over.\n\n${"Keep the door closed and log the temperature. ".repeat(20)}`;
const TASK = { assignee_email: "jordan@example.com", description: NOTES, title: `Fix the walk-in\u200B cooler${"!".repeat(200)}` };
const SIZES = { desktop: { width: 1280, height: 720 }, phone: { width: 390, height: 844 } };

/** Where some of an element's text is on the screen. */
const placeOf = (element: Locator, text: string) =>
  element.evaluate((node, text) => {
    const texts = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    while (texts.nextNode()) {
      const at = texts.currentNode.textContent!.indexOf(text);
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(texts.currentNode, at);
      range.setEnd(texts.currentNode, at + text.length);
      const { top, bottom } = range.getBoundingClientRect();
      return { top, bottom };
    }
    throw new Error(`"${text}" isn't there.`);
  }, text);

for (const [size, viewport] of Object.entries(SIZES)) {
  test(`on a ${size}, an approval card starts with who it's for and opens long text in place`, async ({ page, setReply, signIn }, { project }) => {
    const ask = `Ask Jordan to fix the walk-in cooler. (${project.name}, ${size})`;
    const call = { integration: "Limble", tool: "create_task", arguments: JSON.stringify(TASK) };
    await setReply({
      to: ask,
      title: "Walk-in cooler",
      steps: [{ tool: "mcp_call_tool", input: call }, { text: "Approve it and I'll add the task." }],
    });
    await signIn();
    await page.goto("/integrations");
    await page.getByRole("button", { name: "Connect Limble" }).click();
    const keys = page.getByRole("dialog", { name: "Connect Limble" });
    await keys.getByLabel("Client ID").fill("an-id");
    await keys.getByLabel("Client Secret").fill("a-secret");
    await keys.getByRole("button", { name: "Connect" }).click();
    await expect(page.getByText("Connected just now")).toBeVisible();

    await page.setViewportSize(viewport);
    await page.goto("/");
    await page.getByPlaceholder("Ask anything").fill(ask);
    await page.getByRole("button", { name: "Send message" }).click();
    await expect(page.getByText("Approve it and I'll add the task.")).toBeVisible();
    const approve = page.getByRole("button", { name: "Approve" });
    await expect(approve).toBeInViewport({ ratio: 1 });

    const details = page.locator("pre");
    const who = await placeOf(details, TASK.assignee_email);
    const what = await placeOf(details, "Fix the walk-in");
    const why = await placeOf(details, "The evaporator fan motor");
    expect(who.top).toBeGreaterThan(0);
    expect(what.top).toBeGreaterThan(who.top);
    expect(why.top).toBeGreaterThan(what.top);
    expect((await approve.boundingBox())!.y).toBeGreaterThan(why.bottom);

    await expect(details).toContainText("Fix the walk-in\\u200b cooler");
    await expect(page.getByText("Hidden characters are shown as codes, like \\u200b.")).toBeVisible();

    const rest = details.locator("span");
    const more = details.getByRole("button", { name: /^Show \d+ more characters$/ });
    await expect(rest).toBeHidden();
    await more.click();
    await expect(rest).toBeVisible();
    await expect(details).toContainText(JSON.stringify(NOTES).slice(1, -1));
    // The box is as big as what it says.
    expect(await details.evaluate((box) => [box.scrollWidth - box.clientWidth, box.scrollHeight - box.clientHeight])).toEqual([0, 0]);
    await details.getByRole("button", { name: "Show less" }).click();
    await expect(rest).toBeHidden();
    await expect(more).toBeVisible();
  });
}
