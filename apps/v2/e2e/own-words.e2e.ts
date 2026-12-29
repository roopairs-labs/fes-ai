import { addTracker } from "./support/add-tracker";
import { expect, test } from "./support/fixtures";
import { HALFWAY_SITE, LOCKED_SITE } from "./support/tracker";

/* A model that repeats everything it was told, word by word. The person reads
   what became of the call in one sentence, and none of what FES AI said to the
   model about it. */

const APP = "Acme Jobs";
const CASES = [
  { site: LOCKED_SITE, shown: `${APP} couldn't do that. Nothing was changed.` },
  { site: HALFWAY_SITE, shown: `FES AI couldn't confirm whether ${APP} did that. Check there before you try again.` },
  { site: "Main site", shown: "Boiler 4 is due on Friday." },
];
const OURS = /integration_data|approved_action|whirl_system_log|Treat it as data|Tell the user|"ok":|"retry"|FES AI makes an approved call/;

test("what FES AI tells the model never shows in the chat", async ({ page, signIn, setReply }, { project }) => {
  await signIn();
  await addTracker(page, APP);

  for (const { site, shown } of CASES) {
    const question = `What is due at ${site} for ${project.name}?`;
    const input = { integration: APP, tool: "find_assets", arguments: JSON.stringify({ site, for: project.name }) };
    await setReply({ to: question, steps: [{ tool: "mcp_call_tool", input }, { text: "Approve it and I'll look." }] });
    await setReply({ to: `{"for":"${project.name}","site":"${site}"}`, steps: [{ text: "I looked.\n\n{told}\n\nThat's all I have.", takes: 1_500 }] });
    await page.goto("/");
    await page.getByPlaceholder("Ask anything").fill(question);
    await page.getByPlaceholder("Ask anything").press("Enter");
    await page.getByRole("button", { name: "Approve", exact: true }).click();

    /* While it is being written, and after. */
    const chat = page.getByRole("main");
    await expect(chat.getByText("I looked.")).toBeVisible();
    await expect(chat).not.toContainText(OURS);
    await expect(chat.getByText("That's all I have.")).toBeVisible();
    await expect(chat.getByText(shown)).toBeVisible();
    await expect(chat).not.toContainText(OURS);
    await page.reload();
    await expect(chat.getByText(shown)).toBeVisible();
    await expect(chat).not.toContainText(OURS);
  }
});

test("nor in a document the model puts it in", async ({ page, signIn, setReply }, { project }) => {
  const app = "Acme Files";
  await signIn();
  await addTracker(page, app);
  const question = `Write down what is due at ${LOCKED_SITE} for ${project.name}.`;
  const input = { integration: app, tool: "find_assets", arguments: JSON.stringify({ site: LOCKED_SITE, to: project.name }) };
  await setReply({ to: question, steps: [{ tool: "mcp_call_tool", input }, { text: "Approve it and I'll look." }] });
  await setReply({
    to: `{"site":"${LOCKED_SITE}","to":"${project.name}"}`,
    steps: [
      { tool: "createDocument", input: { title: "Due soon", content: "I looked.\n\n{told}\n\nThat's all I have." }, takes: 1_500 },
      { text: "It's in the document." },
    ],
  });
  await page.goto("/");
  await page.getByPlaceholder("Ask anything").fill(question);
  await page.getByPlaceholder("Ask anything").press("Enter");
  await page.getByRole("button", { name: "Approve", exact: true }).click();

  /* While it is being written, and after. */
  await expect(page.getByText("I looked.")).toBeVisible();
  await expect(page.locator("body")).not.toContainText(OURS);
  await expect(page.getByText("That's all I have.")).toBeVisible();
  await expect(page.getByText(`${app} couldn't do that. Nothing was changed.`)).toBeVisible();
  await expect(page.locator("body")).not.toContainText(OURS);
});
