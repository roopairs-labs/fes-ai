import { expect, test } from "./support/fixtures";

/* "Add to chat" sits above the text selected in a document, or below it when
   the top of the document would cut the button off. */

test("Add to chat shows whole on the top line of a document", async ({ browserName, page, setReply, signIn }) => {
  const question = `Write a fryer checklist for ${browserName}.`;
  const steps = Array.from({ length: 40 }, (_, index) => `Step ${index + 1}: wipe it down.`);
  await setReply({
    to: question,
    steps: [
      { tool: "createDocument", input: { title: "Fryer checklist", content: steps.join("\n\n") } },
      { text: "It is open beside the chat." },
    ],
  });
  await signIn();
  await page.goto("/");
  await page.getByPlaceholder("Ask anything").fill(question);
  await page.getByPlaceholder("Ask anything").press("Enter");

  const editor = page.locator('.ProseMirror[contenteditable="true"]');
  const button = page.getByRole("button", { name: "Add to chat" });
  const word = { position: { x: 10, y: 10 } };
  /* The editor puts its cursor back just after it first gets focus, which can
     undo a double-click on a busy page. */
  await editor.getByText(steps[2]).click();
  await expect(editor).toBeFocused();
  await editor.getByText(steps[0]).dblclick(word);
  await expect(button).toBeInViewport({ ratio: 0.99 });

  await editor.getByText(steps[20]).evaluate((line) => line.scrollIntoView({ block: "start" }));
  await editor.getByText(steps[20]).dblclick(word);
  await expect(button).toBeInViewport({ ratio: 0.99 });
  await button.click();
  await expect(page.getByPlaceholder("Ask anything")).toHaveValue(/> Step/);
});
