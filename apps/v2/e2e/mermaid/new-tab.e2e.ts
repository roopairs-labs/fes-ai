import { expect, test } from "../support/fixtures";

test("a diagram with a line break in a box opens in a new tab", async ({ context, page, setReply, signIn }) => {
  const question = "Draw what to do when the ice machine leaks.";
  await setReply({
    to: question,
    steps: [
      {
        text: [
          "Turn off the water first.",
          "",
          "```mermaid",
          "flowchart TD",
          '  A["Ice machine<br/>leaks"] --> B[Close the water valve]',
          "```",
        ].join("\n"),
      },
    ],
  });
  await signIn();
  await page.goto("/");
  await page.getByPlaceholder("Ask anything").fill(question);
  await page.getByPlaceholder("Ask anything").press("Enter");

  const opened = context.waitForEvent("page");
  await page.getByRole("button", { name: "Open diagram in a new tab" }).click();
  const tab = await opened;
  await expect(tab.getByText("Ice machine")).toBeVisible();
  await expect(tab.getByText("Close the water valve")).toBeVisible();
});
