import type { Page } from "@playwright/test";
import { api } from "@whirl/backend/convex/_generated/api";

import { interceptConvex } from "./support/convex-traffic";
import { expect, test } from "./support/fixtures";

/* A chat is one big read and many small ones. When the small ones fail, the
   conversation and the sidebar stay, and what's missing says so. */

/** What a chat reads besides its own words. */
const EXTRAS = [
  api.admin.getActiveMultiplier,
  api.agents.listAgents,
  api.agents.threadAgent,
  api.documents.getDocument,
  api.folders.listForCurrentUser,
  api.html.getHtmlArtifact,
  api.integrationStore.listInstalled,
  api.mcpServers.listServers,
  api.threads.runningThreadIds,
];
const REPLY = api.messages.getStreamBody;
const AGENTS = api.agents.listAgents;

const messageBox = (page: Page) => page.getByPlaceholder("Ask anything");
const tryAgain = (page: Page) => page.getByRole("button", { name: /^(Try again|Retry)$/ });

async function ask(page: Page, question: string) {
  await page.goto("/");
  await messageBox(page).fill(question);
  await messageBox(page).press("Enter");
}

test("a chat and the sidebar stay when everything around them fails to load", async ({ browserName, page, setReply, signIn }) => {
  const convex = await interceptConvex(page);
  await signIn();
  const question = `What did the ${browserName} visit to store 14 find?`;
  await setReply({
    to: question,
    title: "Store 14 visit",
    steps: [
      { tool: "createDocument", input: { title: "Visit notes", content: "Door gasket torn." } },
      { tool: "createInlineHtml", input: { title: "Box temperature", html: "<p>12 F at noon</p>" } },
      { text: "The gasket is torn on the hinge side." },
    ],
  });
  const answer = page.getByText("The gasket is torn on the hinge side.");
  const chatRow = page.locator("#app-sidebar").getByRole("button", { name: "Store 14 visit", exact: true });
  const folder = page.locator("#app-sidebar").getByText("Freezers", { exact: true });
  await ask(page, question);
  await expect(answer).toBeVisible();

  await page.getByRole("button", { name: "Actions for Store 14 visit" }).press("Enter");
  await page.getByRole("menuitem", { name: "Move to folder" }).press("ArrowRight");
  await page.getByRole("menuitem", { name: "New folder…" }).press("Enter");
  await page.getByRole("dialog", { name: "New folder" }).getByRole("textbox").fill("Freezers");
  await page.keyboard.press("Enter");
  await expect(folder).toBeVisible();
  /* The sidebar keeps a copy for the next visit once it has nothing else to do. */
  await expect
    .poll(() => page.evaluate(() => JSON.stringify(localStorage).includes("Freezers")))
    .toBe(true);

  EXTRAS.forEach(convex.fail);
  await page.reload();
  await expect(answer).toBeVisible();
  await expect(messageBox(page)).toBeEditable();
  for (const missing of ["This visualization", "Your folders"]) {
    await expect(page.getByText(`${missing} couldn't load.`)).toBeVisible();
  }
  await expect(folder).toBeVisible();
  await expect(chatRow).toBeAttached();
  /* It has its name from the reply, and opens. The document says what's wrong. */
  await expect(page.getByRole("button", { name: /Visit notes/ })).toBeVisible();

  EXTRAS.forEach(convex.heal);
  /* The folders and the visual come back together, the agents on their own. */
  await expect(tryAgain(page)).toHaveCount(3);
  await tryAgain(page).first().click();
  await expect(tryAgain(page)).toHaveCount(1);
  await tryAgain(page).click();
  await expect(tryAgain(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Visit notes/ })).toBeVisible();
  await expect(page.frameLocator("main iframe").getByText("12 F at noon")).toBeVisible();
  await expect(page.getByRole("button", { name: "Choose an agent" })).toBeVisible();
});

test("a reply that can't be followed while it's written still arrives", async ({ browserName, page, setReply, signIn }) => {
  const convex = await interceptConvex(page);
  await signIn();
  const question = `How long has the ${browserName} freezer been warm?`;
  await setReply({ to: question, steps: [{ wait: 1_500, text: "Since Tuesday morning." }] });
  convex.fail(REPLY);
  await ask(page, question);
  await expect(page.getByText("Since Tuesday morning.")).toBeVisible();
  await expect(page.getByRole("main").getByText(question)).toBeVisible();
});

test("an agent picked for a new chat can be picked again after the list couldn't load", async ({ page, signIn }) => {
  const convex = await interceptConvex(page);
  await signIn();
  await page.goto("/");
  await page.getByRole("button", { name: "Choose an agent" }).click();
  await page.getByRole("menuitem", { name: /^Parts Finder/ }).click();
  await expect(page.getByRole("button", { name: "Agent: Parts Finder. Change agent" })).toBeVisible();

  convex.fail(AGENTS);
  await convex.disconnect();
  await expect(tryAgain(page)).toBeVisible();
  await expect(messageBox(page)).toBeEditable();

  convex.heal(AGENTS);
  await tryAgain(page).click();
  await expect(page.getByRole("button", { name: "Agent: Parts Finder. Change agent" })).toBeVisible();
});
