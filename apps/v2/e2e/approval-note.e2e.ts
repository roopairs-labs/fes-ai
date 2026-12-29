import { addTracker } from "./support/add-tracker";
import { expect, test } from "./support/fixtures";

/* What the model writes while an approval card waits is about an open card. Once
   the card is answered, the reply no longer says it as if it still were. */

const NOTE = "An approval card is on your screen now, please approve it.";
const SHOW = "Show what was written while waiting";

const ANSWERS = [
  { button: "Approve", status: "You approved this. It ran." },
  { button: "Deny", status: "You denied this. Nothing was sent." },
];

for (const { button, status } of ANSWERS) {
  test(`after ${button}, the reply stops asking for approval`, async ({ page, signIn, setReply }, { project }) => {
    const app = `Tracker ${button} ${project.name}`;
    const question = `Which boiler is due in ${app}?`;
    const call = { integration: app, tool: "find_assets", arguments: "{}" };
    await setReply({ to: question, steps: [{ tool: "mcp_call_tool", input: call }, { text: NOTE }] });
    await setReply({
      to: `Approved. FES AI runs "find_assets" on ${app} itself.`,
      steps: [{ text: "Boiler 4, on Friday." }],
    });
    await signIn();
    await addTracker(page, app);
    await page.goto("/");
    await page.getByPlaceholder("Ask anything").fill(question);
    await page.getByPlaceholder("Ask anything").press("Enter");
    /* While the card is open, what the model says about it is true. */
    await expect(page.getByText(NOTE)).toBeVisible();

    await page.getByRole("button", { name: button, exact: true }).click();
    await expect(page.getByText(status)).toBeVisible();
    await expect(page.getByText(NOTE)).toHaveCount(0);

    /* The same for a chat opened again later, and nothing is lost. */
    await page.reload();
    await expect(page.getByText(status)).toBeVisible();
    await expect(page.getByText(NOTE)).toHaveCount(0);
    await page.getByRole("button", { name: SHOW }).click();
    await expect(page.getByText(NOTE)).toBeVisible();
    await page.getByRole("button", { name: "Hide what was written while waiting" }).click();
    await expect(page.getByText(NOTE)).toHaveCount(0);
  });
}
