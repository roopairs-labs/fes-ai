import { addTracker } from "./support/add-tracker";
import { expect, test } from "./support/fixtures";
import { LONG_LIST, LONG_SITE, PAGED_SITE } from "./support/tracker";

/* An app can send more than fits in front of the model. What the reply says
   about it is worked out on every row, from the one call someone approved. */

const APP = "Equipment list";
const REPAIRS = "11733.48"; // 602 repairs at 19.99, and 601 refunds of 0.50
const PART = `This is only part of the list: ${APP} has 320 rows and sent 100.`;

const CASES = [
  {
    site: LONG_SITE,
    /* Only a model that was told how long the list is finds this reply. */
    told: `assets: ${LONG_LIST} rows`,
    work: { work: "sum", field: "repairs" },
    text: "Complete: {tool:complete}. {tool:rows} repairs come to {tool:sum}.",
    shown: `Complete: true. ${LONG_LIST} repairs come to ${REPAIRS}.`,
  },
  {
    site: PAGED_SITE,
    told: "it says it has 320 and sent 100",
    work: { work: "count", where: [{ field: "kind", is: "equals", value: "boiler" }] },
    /* This model forgets to say that it only saw one page. */
    text: "There are {tool:count} boilers.",
    shown: "There are 34 boilers.",
    added: PART,
  },
  {
    site: PAGED_SITE,
    told: "it says it has 320 and sent 100",
    work: { work: "count", where: [{ field: "kind", is: "equals", value: "boiler" }] },
    /* And this one does say so. The line is there all the same. */
    text: "I only saw some of them, 100 of 320. There are {tool:count} boilers.",
    shown: "I only saw some of them, 100 of 320. There are 34 boilers.",
    added: PART,
  },
];

test("a long list from an app is added up in full, and one page of a list is called that", async ({ page, signIn, setReply }, { project }) => {
  await signIn();
  await addTracker(page, APP);

  for (const { site, told, work, text, shown, added } of CASES) {
    const question = `What do repairs cost at ${site}, ${project.name}?`;
    const input = { integration: APP, tool: "find_assets", arguments: JSON.stringify({ site }) };
    await setReply({ to: question, steps: [{ tool: "mcp_call_tool", input }, { text: "Approve it and I'll look." }] });
    await setReply({ to: told, steps: [{ tool: "read_app_answer", input: work }, { text }] });
    await page.goto("/");
    await page.getByPlaceholder("Ask anything").fill(question);
    await page.getByPlaceholder("Ask anything").press("Enter");
    await page.getByRole("button", { name: "Approve", exact: true }).click();
    await expect(page.getByText(shown, { exact: true })).toBeVisible();
    await expect(page.getByText(/only part of the list/)).toHaveText(added ? [added] : []);
    await expect(page.getByText("You approved this. It ran.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Approve", exact: true })).toHaveCount(0);
  }
});
