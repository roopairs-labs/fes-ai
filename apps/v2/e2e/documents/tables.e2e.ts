import { expect, test } from "../support/fixtures";

const LOG = "Cooler log\n\n| Unit | Temp |\n| --- | --- |\n| Cooler 1 | 38 F |\n\nEnd of log.";
const SHEET = "<table><tr><td>Site</td><td>Hours</td></tr><tr><td>Oakland</td><td>41</td></tr></table>";
const CELLS = ["Fremont", "", "Unit", "Temp", "Cooler 1, by the door checked at noon", "38 F", "Site", "Hours", "Oakland", "41"];

test("a document keeps its tables after they're edited", async ({ browserName, page, setReply, signIn }) => {
  const question = `Start a temperature sheet for ${browserName}.`;
  await setReply({
    to: question,
    steps: [
      { tool: "createDocument", input: { title: "Cooler log sheet", content: LOG } },
      { text: "It is open beside the chat." },
    ],
  });
  await signIn();
  await page.goto("/");
  await page.getByPlaceholder("Ask anything").fill(question);
  await page.getByPlaceholder("Ask anything").press("Enter");
  await expect(page.getByText("It is open beside the chat.")).toBeVisible();

  const editor = page.locator('.ProseMirror[contenteditable="true"]');
  const cells = editor.locator("th, td");
  await expect(cells).toHaveCount(4);

  /* The editor learns where a click put the caret a few frames later, and at
     once when something is typed. So something is typed before each key or
     paste that the editor handles itself. */
  await editor.getByText("Cooler 1").click();
  await page.keyboard.press("End");
  await page.keyboard.type(", by the door");
  await page.keyboard.press("Enter");
  await page.keyboard.type("checked at noon");

  await editor.getByText("Unit").click();
  await page.getByRole("button", { name: "Add row above" }).click();
  await page.keyboard.press("ArrowUp");
  await page.keyboard.type("Fremont");

  await editor.getByText("End of log.").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Hours by site:");
  await editor.evaluate((element, html) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/html", html);
    element.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  }, SHEET);
  await expect(cells).toHaveText(CELLS, { useInnerText: true });

  /* The save goes out 0.6 seconds after the last change. */
  await page.waitForTimeout(2000);
  await page.reload();
  await page.getByRole("button", { name: /Cooler log sheet/ }).click();
  await expect(cells).toHaveText(CELLS, { useInnerText: true });
});
