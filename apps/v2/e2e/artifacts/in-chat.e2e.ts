import { expect, test } from "../support/fixtures";

test("a React artifact in a chat opens with no referrer", async ({ page, setReply, signIn }) => {
  const question = "Show me the walk-in's hours.";
  const answer = "Here are the hours.";
  await setReply({
    to: question,
    steps: [
      {
        tool: "createReactArtifact",
        input: {
          title: "Hours",
          mode: "inline",
          code: "export default function Hours() { return <p>Referrer: {document.referrer || 'none'}</p>; }",
        },
      },
      { text: answer },
    ],
  });
  await signIn();
  await page.goto("/");
  await page.getByPlaceholder("Ask anything").fill(question);
  await page.getByPlaceholder("Ask anything").press("Enter");
  await expect(page.getByText(answer)).toBeVisible();
  await expect(page.frameLocator('iframe[src="/artifact-frame"]').getByText("Referrer: none")).toBeVisible();
});
