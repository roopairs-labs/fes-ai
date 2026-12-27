import { api } from "@whirl/backend/convex/_generated/api";

import { interceptConvex } from "./support/convex-traffic";
import { expect, test } from "./support/fixtures";

/** What a chat reads besides its own words. */
const EXTRAS = [
  api.admin.getActiveMultiplier,
  api.agents.listAgents,
  api.agents.threadAgent,
  api.documents.getDocument,
  api.folders.listForCurrentUser,
  api.html.getHtmlArtifact,
  api.serverLoad.getServerLoad,
  api.threads.runningThreadIds,
];
const DOCUMENT = api.documents.getDocument;
const AGENTS = api.agents.listAgents;

test("a chat stays up when everything around its words fails to load", async ({ browserName, page, setReply, signIn }) => {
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
  const messageBox = page.getByPlaceholder("Ask anything");
  const answer = page.getByText("The gasket is torn on the hinge side.");
  const visual = page.frameLocator("main iframe").getByText("12 F at noon");
  await page.goto("/");
  await messageBox.fill(question);
  await messageBox.press("Enter");
  await expect(answer).toBeVisible();

  EXTRAS.forEach(convex.fail);
  await page.reload();
  await expect(answer).toBeVisible();
  await expect(messageBox).toBeEditable();
  await expect(page.getByText("This visualization couldn't load.")).toBeVisible();
  await expect(page.getByText("Your folders couldn't load.")).toBeVisible();
  await expect(page.locator("#app-sidebar").getByRole("button", { name: "Store 14 visit", exact: true })).toBeVisible();

  await page.getByRole("button", { name: /Visit notes/ }).click();
  await expect(page.getByText("This document couldn't load.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Close document" })).toBeVisible();

  EXTRAS.forEach(convex.heal);
  const tryAgain = page.getByRole("button", { name: "Try again" });
  for (let left = 3; left > 0; left--) {
    await expect(tryAgain).toHaveCount(left);
    await tryAgain.first().click();
  }
  await expect(page.locator(".ProseMirror").getByText("Door gasket torn.")).toBeVisible();
  await expect(visual).toBeVisible();
  await expect(tryAgain).toHaveCount(0);
});

test("what was typed in a document is there again after it couldn't load", async ({ browserName, page, setReply, signIn }) => {
  const convex = await interceptConvex(page);
  await signIn();
  const question = `Write up the ${browserName} freezer for me.`;
  await setReply({
    to: question,
    steps: [
      { tool: "createDocument", input: { title: "Freezer write-up", content: "Fan is loud." } },
      { text: "It is beside the chat." },
    ],
  });
  await page.goto("/");
  await page.getByPlaceholder("Ask anything").fill(question);
  await page.getByPlaceholder("Ask anything").press("Enter");
  const editor = page.locator('.ProseMirror[contenteditable="true"]');
  await editor.getByText("Fan is loud.").click();
  await page.keyboard.press("End");

  /* Saving changes the document, so it's read again, and that fails. */
  convex.fail(DOCUMENT);
  await page.keyboard.type(" Belt ordered.");
  await expect(page.getByText("This document couldn't load.")).toBeVisible();

  convex.heal(DOCUMENT);
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(editor.getByText("Fan is loud. Belt ordered.")).toBeVisible();
});

test("the Agents page says when its list can't load", async ({ page, signIn }) => {
  const convex = await interceptConvex(page);
  await signIn();
  convex.fail(AGENTS);
  await page.goto("/agents");
  await expect(page.getByText("Agents couldn't load.")).toBeVisible();

  convex.heal(AGENTS);
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("heading", { name: "Starter agents" })).toBeVisible();
  await expect(page.getByText("Parts Finder")).toBeVisible();
});
