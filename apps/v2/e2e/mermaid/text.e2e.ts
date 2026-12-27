import { expect, test } from "../support/fixtures";

test("a flowchart can be read as text, with each answer and where it leads", async ({ page, setReply, signIn }) => {
  const question = "What do I check when the walk-in cooler is warm?";
  await setReply({
    to: question,
    steps: [
      {
        text: [
          "Start with the fan.",
          "",
          "```mermaid",
          "flowchart TD",
          "  A[Cooler is warm] --> B{Is the fan running?}",
          "  B -- Yes --> C[Clean the coil]",
          "  B -- No --> D[Call a Service Company]",
          "```",
        ].join("\n"),
      },
    ],
  });
  await signIn();
  await page.goto("/");
  await page.getByPlaceholder("Ask anything").fill(question);
  await page.getByPlaceholder("Ask anything").press("Enter");

  const drawing = page.getByRole("img", { name: "Diagram", exact: true });
  await expect(drawing).toBeVisible();

  await page.getByRole("button", { name: "Show as text" }).click();
  await expect(page.getByRole("listitem").filter({ hasText: "→" })).toHaveText([
    "Cooler is warm → Is the fan running?",
    "Is the fan running? (Yes) → Clean the coil",
    "Is the fan running? (No) → Call a Service Company",
  ]);
  await expect(drawing).toBeHidden();

  await page.getByRole("button", { name: "Show the diagram" }).click();
  await expect(drawing).toBeVisible();
});
