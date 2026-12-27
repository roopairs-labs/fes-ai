import { expect, test } from "../support/fixtures";

test.use({ viewport: { width: 375, height: 667 }, isMobile: true, hasTouch: true });

test("a wide diagram's words can be read on a phone, from one end to the other", async ({ page, setReply, signIn }) => {
  const question = "Draw how to find out why the dishwasher won't drain.";
  const answer = "Start with the strainer.";
  await setReply({
    to: question,
    steps: [
      {
        text: [
          answer,
          "",
          "```mermaid",
          "flowchart LR",
          "  A[Machine will not drain] --> B{Is the strainer blocked?}",
          "  B -- Yes --> C[Rinse the strainer and run a cycle]",
          "  B -- No --> D{Does the solenoid click?}",
          "  D -- Yes --> E[Check the drain line]",
          "  D -- No --> F[Replace the drain valve]",
          "```",
        ].join("\n"),
      },
    ],
  });
  await signIn();
  await page.goto("/");
  await page.getByPlaceholder("Ask anything").fill(question);
  await page.getByRole("button", { name: "Send message" }).tap();
  await expect(page.getByText(answer)).toBeVisible();

  const first = page.getByText("Machine will not drain");
  await first.scrollIntoViewIfNeeded();
  await expect(first).toBeInViewport({ ratio: 0.99 });
  const letters = await first.evaluate((label) => {
    const drawing = label.closest("svg")!;
    const shrunk = drawing.getBoundingClientRect().width / drawing.viewBox.baseVal.width;
    return parseFloat(getComputedStyle(label).fontSize) * shrunk;
  });
  expect(letters).toBeGreaterThan(11);

  const last = page.getByText("Replace the drain valve");
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport({ ratio: 0.99 });
});
