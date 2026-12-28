import type { Page } from "@playwright/test";

import { expect, test } from "../support/fixtures";
import type { Reply } from "../support/model";

/* On a busy machine the frame now and then misses a request, and the card only
   moves on after the page's own 15 s render limit. */
const PAST_THE_RENDER_LIMIT = { timeout: 30_000 };

/** Has FES AI answer with this diagram. */
async function askFor(page: Page, setReply: (reply: Reply) => Promise<void>, question: string, code: string[]) {
  await setReply({ to: question, steps: [{ text: ["Start with the fan.", "", "```mermaid", ...code, "```"].join("\n") }] });
  await page.goto("/");
  await page.getByPlaceholder("Ask anything").fill(question);
  await page.getByRole("button", { name: "Send message" }).click();
}

test("a flowchart is one picture with a name, described by its steps", async ({ page, setReply, signIn }) => {
  await signIn();
  await askFor(page, setReply, "What do I check when the walk-in cooler is warm?", [
    "flowchart TD",
    "  A[Cooler is warm] --> B{Is the fan running?}",
    "  B -- Yes --> C[Clean the coil]",
    "  B -- No --> D[Call a Service Company]",
  ]);

  const drawing = page.getByRole("img", { name: "Diagram", exact: true });
  await expect(drawing).toBeVisible(PAST_THE_RENDER_LIMIT);
  await expect(drawing).toHaveAttribute(
    "aria-description",
    [
      "Cooler is warm → Is the fan running?",
      "Is the fan running? (Yes) → Clean the coil",
      "Is the fan running? (No) → Call a Service Company",
    ].join("; "),
  );
});

test("a link in a named flowchart can still be reached", async ({ page, setReply, signIn }) => {
  await signIn();
  await askFor(page, setReply, "Where is the manual for the warm walk-in cooler?", [
    "flowchart TD",
    "  A[Cooler is warm] --> B[Read the manual]",
    '  click B href "https://example.com/manual"',
  ]);

  const drawing = page.getByRole("group", { name: "Diagram", exact: true });
  /* Playwright's roles don't count the xlink:href Mermaid writes. It draws once
     more when the reply ends, which drops the focus, so this may take two goes. */
  await expect(drawing).toBeVisible(PAST_THE_RENDER_LIMIT);
  const asked = page.getByRole("dialog");
  await expect(async () => {
    // The open dialog hides the drawing, so press only while it is closed.
    if (!(await asked.isVisible())) {
      await drawing.locator("a", { hasText: "Read the manual" }).press("Enter", { timeout: 2_000 });
    }
    await expect(asked).toContainText("https://example.com/manual", { timeout: 2_000 });
  }).toPass();
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("the source of a diagram that can't be drawn wraps", async ({ page, setReply, signIn }) => {
    await signIn();
    await askFor(page, setReply, "Draw the reset steps for the evaporator fan.", [
      "flowchart TD",
      "  A[Walk-in cooler is warm and the evaporator fan motor is not running at all today] --> B{Did the reset help?",
      "  B -- No --> C[https://example.com/manuals/walk-in-cooler/evaporator-fan-motor-replacement-guide]",
    ]);

    await expect(page.getByText("Diagram couldn’t be drawn")).toBeVisible(PAST_THE_RENDER_LIMIT);
    const source = page.locator("pre", { hasText: "Did the reset help?" });
    expect(await source.evaluate((box) => box.scrollWidth - box.clientWidth)).toBe(0);
  });
});
