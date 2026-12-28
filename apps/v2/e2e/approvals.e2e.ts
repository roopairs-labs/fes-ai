import type { Locator, Page } from "@playwright/test";

import { expect, test } from "./support/fixtures";

const NOTES = `The evaporator fan motor seized and the coil iced over.\n\n${"Keep the door closed and log the temperature. ".repeat(20)}`;
const TASK = { assignee_email: "jordan@example.com", cc_emails: ["sam@example.com", "lee@example.com"], description: NOTES, title: `Fix the walk-in\u200B cooler${"!".repeat(200)}` };
const SIZES = { desktop: { width: 1280, height: 720 }, phone: { width: 390, height: 844 }, "small phone": { width: 360, height: 640 } };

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

async function connectLimble(page: Page) {
  await page.goto("/integrations");
  await page.getByRole("button", { name: "Connect Limble" }).click();
  const keys = page.getByRole("dialog", { name: "Connect Limble" });
  await keys.getByLabel("Client ID").fill("an-id");
  await keys.getByLabel("Client Secret").fill("a-secret");
  await keys.getByRole("button", { name: "Connect" }).click();
  await expect(page.getByText("Connected just now")).toBeVisible();
}

for (const [size, viewport] of Object.entries(SIZES)) {
  test(`on a ${size}, an approval card says plainly what happens and to whom, and keeps the exact call behind a button`, async ({ page, setReply, signIn }, { project }) => {
    const ask = `Ask Jordan to fix the walk-in cooler. (${project.name}, ${size})`;
    const call = { integration: "Limble", tool: "create_task", arguments: JSON.stringify(TASK) };
    await setReply({
      to: ask,
      title: "Walk-in cooler",
      steps: [{ tool: "mcp_call_tool", input: call }, { text: "Approve it and I'll add the task." }],
    });
    await signIn();
    await connectLimble(page);

    await page.setViewportSize(viewport);
    await page.goto("/");
    await page.getByPlaceholder("Ask anything").fill(ask);
    await page.getByRole("button", { name: "Send message" }).click();
    await expect(page.getByText("Approve it and I'll add the task.")).toBeVisible();
    const approve = page.getByRole("button", { name: "Approve" });
    await expect(approve).toBeInViewport({ ratio: 1 });

    // On a small phone the top of the card is above the screen.
    const goesTo = page.getByText(`Goes to ${TASK.assignee_email} and 2 others`);
    await expect(goesTo).toBeInViewport({ ratio: 1 });
    await expect(page.getByText("Use “Create task” in Limble (mcp.limblecmms.com)", { exact: true })).toBeVisible();
    await expect(page.getByText("“Create task” is Limble's own name for this. We can't check what it does.")).toBeVisible();
    await expect(page.getByText("create_task")).toHaveCount(0);

    const fields = page.locator("dl").first();
    const who = await placeOf(fields, TASK.assignee_email);
    const what = await placeOf(fields, "Fix the walk-in");
    const why = await placeOf(fields, "The evaporator fan motor");
    expect(what.top).toBeGreaterThan(who.top);
    expect(why.top).toBeGreaterThan(what.top);
    expect((await approve.boundingBox())!.y).toBeGreaterThan(why.bottom);

    await expect(fields).toContainText("Fix the walk-in\\u200b cooler");
    await expect(page.getByText("Hidden characters are shown as codes, like \\u200b.")).toBeVisible();

    const notes = fields.locator("dd").last();
    await notes.getByRole("button", { name: /^Show \d+ more characters$/ }).click();
    await expect(notes).toContainText(NOTES.trim());
    await notes.getByRole("button", { name: "Show less" }).click();

    await page.getByRole("button", { name: "Show details" }).click();
    await expect(page.getByText("Runs create_task on Limble with:")).toBeVisible();
    const details = page.locator("pre");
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
    await page.getByRole("button", { name: "Hide details" }).click();
    await expect(details).toHaveCount(0);
  });
}

test("two approval cards in one reply come in the order it asked", async ({ page, setReply, signIn }, { project }) => {
  const ask = `Get both walk-ins fixed. (${project.name})`;
  const titles = ["Fix the walk-in at Main St", "Fix the walk-in at Oak Ave"];
  const calls = titles.map((title) => ({
    tool: "mcp_call_tool",
    input: { integration: "Limble", tool: "create_task", arguments: JSON.stringify({ title }) },
  }));
  await setReply({ to: ask, steps: [{ calls }, { text: "Approve both and I'll add the tasks." }] });
  await signIn();
  await connectLimble(page);
  await page.goto("/");
  await page.getByPlaceholder("Ask anything").fill(ask);
  await page.getByPlaceholder("Ask anything").press("Enter");
  await expect(page.getByText("Approve both and I'll add the tasks.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Approve" })).toHaveCount(2);
  await expect(page.locator("dd").filter({ hasText: "Fix the walk-in" })).toHaveText(titles);
});
