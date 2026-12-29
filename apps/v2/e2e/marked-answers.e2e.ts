import { addTracker } from "./support/add-tracker";
import { expect, test } from "./support/fixtures";
import { MARKED_PATH, UNCLOSED_SITE } from "./support/tracker";

/* An app that puts its records in a marked block. They are counted from the
   block, and a block that isn't closed is never counted. */

const APP = "Marked list";
const CASES = [
  {
    site: "Marked site",
    steps: [
      { tool: "read_app_answer", input: { work: "count", where: [{ field: "kind", is: "equals", value: "boiler" }] } },
      { text: "There are {tool:count} boilers." },
    ],
    shown: "There are 34 boilers.",
    added: `This is only part of the list: ${APP} has 320 rows and sent 100.`,
  },
  {
    site: UNCLOSED_SITE,
    /* This model makes a number up. */
    steps: [{ text: "There are 34 boilers." }],
    shown: "There are 34 boilers.",
    added: `FES AI couldn't read ${APP}'s answer, so no count or total here comes from it.`,
  },
];

test("a list in a marked block is counted, and one that can't be read is called that", async ({ page, signIn, setReply }, { project }) => {
  await signIn();
  await addTracker(page, APP, MARKED_PATH);

  for (const { site, steps, shown, added } of CASES) {
    const question = `How many boilers are at ${site}, ${project.name}?`;
    const input = { integration: APP, tool: "find_assets", arguments: JSON.stringify({ site }) };
    await setReply({ to: question, steps: [{ tool: "mcp_call_tool", input }, { text: "Approve it and I'll look." }] });
    /* Found by the approved call that the model is told about. */
    await setReply({ to: `on ${APP} with arguments {"site":"${site}"}`, steps });
    await page.goto("/");
    await page.getByPlaceholder("Ask anything").fill(question);
    await page.getByPlaceholder("Ask anything").press("Enter");
    await page.getByRole("button", { name: "Approve", exact: true }).click();
    await expect(page.getByText(shown, { exact: true })).toBeVisible();
    await expect(page.getByText(added, { exact: true })).toBeVisible();
  }
});
