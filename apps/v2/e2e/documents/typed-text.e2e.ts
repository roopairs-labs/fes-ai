import { expect, test } from "../support/fixtures";

const AGREEMENT = [
  "Service agreement for [Customer name]",
  "The visit costs 2 x $45=$90. Read the [valve guide](https://en.wiki.test/Valve_(mechanics)) first.",
  "> It keeps tripping.\\\n> *Dana, site manager*",
  "Signed: [TBD]",
].join("\n\n");

test("a document reads the same after it's edited and opened again", async ({
  browserName,
  page,
  setReply,
  signIn,
}) => {
  await signIn();
  const question = `Draft a service agreement for ${browserName}.`;
  await setReply({
    to: question,
    steps: [
      { tool: "createDocument", input: { title: "Service agreement", content: AGREEMENT } },
      { text: "It is open beside the chat." },
    ],
  });
  await page.goto("/");
  await page.getByPlaceholder("Ask anything").fill(question);
  await page.getByPlaceholder("Ask anything").press("Enter");

  const editor = page.locator('.ProseMirror[contenteditable="true"]');
  await editor.getByText("Signed:").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" by ____");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("- 4 F at noon");

  /* The save goes out 0.6 seconds after the last change. */
  await page.waitForTimeout(2000);
  await page.reload();
  await page.getByRole("button", { name: /Service agreement/ }).click();
  await expect(editor.locator("p")).toHaveText(
    [
      "Service agreement for [Customer name]",
      "The visit costs 2 x $45=$90. Read the valve guide first.",
      "It keeps tripping. Dana, site manager",
      "Signed: [TBD] by ____ - 4 F at noon",
    ],
    { useInnerText: true },
  );
  await expect(editor.getByRole("link", { name: "valve guide" })).toHaveAttribute(
    "href",
    "https://en.wiki.test/Valve_(mechanics)",
  );
});
