import { api } from "@whirl/backend/convex/_generated/api";

import { interceptConvex } from "../support/convex-traffic";
import { expect, test } from "../support/fixtures";

/* The editor writes a list its own way, with "-" where this one has "*". It
   once loaded such a document twice, so Undo had something to take back. */
const STEPS = "Every night:\n\n* Cover the fryer\n* Lock the walk-in";

test("a document that was just opened has nothing to undo or save", async ({ browserName, page, setReply, signIn }) => {
  const question = `Write down the closing steps for ${browserName}.`;
  await setReply({
    to: question,
    steps: [
      { tool: "createDocument", input: { title: "Closing steps", content: STEPS } },
      { text: "It is open beside the chat." },
    ],
  });
  await signIn();
  const convex = await interceptConvex(page);
  await page.goto("/");
  await page.getByPlaceholder("Ask anything").fill(question);
  await page.getByPlaceholder("Ask anything").press("Enter");
  await expect(page.getByText("It is open beside the chat.")).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: /Closing steps/ }).click();

  const editor = page.locator('.ProseMirror[contenteditable="true"]');
  const undo = page.getByRole("button", { name: "Undo" });
  await editor.getByText("Lock the walk-in").click();
  await expect(editor).toBeFocused();
  /* A save goes out 0.6 seconds after a change. */
  await page.waitForTimeout(1000);
  await expect(undo).toBeDisabled();

  await page.keyboard.press("End");
  await page.keyboard.type(" and the gate");
  await expect(undo).toBeEnabled();
  await expect.poll(() => convex.sent(api.documents.updateDocumentContent).map(({ content }) => content)).toEqual([
    "Every night:\n\n- Cover the fryer\n- Lock the walk-in and the gate",
  ]);
});
