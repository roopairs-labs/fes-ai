import { expect, test } from "./support/fixtures";
import { BROKEN_SITE, CLOSED_SITE, TRACKER_KEY, TRACKER_URL } from "./support/tracker";

/* An app can answer an approved call and still say no. The card must not say
   that it ran, and the step above it must not say the app was out of reach. */

const CASES = [
  {
    site: CLOSED_SITE,
    says: "You approved this, but it didn't run.",
    why: "Tracker says: “You can't open equipment at this site.”",
  },
  {
    site: BROKEN_SITE,
    says: "Tracker answered with an error.",
    why: "Tracker says: “Something went wrong halfway.” Check Tracker before you try again, in case part of it went through.",
  },
];

test("a card says when the app turned the call down, and when it answered with an error", async ({ page, signIn, setReply }, { project }) => {
  await signIn();
  await page.goto("/integrations");
  await page.getByRole("button", { name: /^Advanced/ }).click();
  const servers = page.locator("section").filter({ has: page.getByText("Custom MCP servers", { exact: true }) }).last();
  await servers.getByRole("button", { name: "Add server", exact: true }).click();
  await servers.getByLabel("Name").fill("Tracker");
  await servers.getByLabel("Server URL").fill(`${TRACKER_URL}/mcp`);
  await servers.getByRole("button", { name: "Add header", exact: true }).click();
  await servers.getByPlaceholder("Authorization", { exact: true }).fill("Authorization");
  await servers.getByPlaceholder("Bearer …").fill(`Bearer ${TRACKER_KEY}`);
  await servers.getByRole("button", { name: "Add server", exact: true }).click();
  await expect(servers.getByRole("button", { name: "Edit Tracker" })).toBeVisible();

  for (const { site, says, why } of CASES) {
    const question = `Which boiler is due at ${site}, ${project.name}?`;
    const input = { integration: "Tracker", tool: "find_assets", arguments: JSON.stringify({ site }) };
    await setReply({ to: question, steps: [{ tool: "mcp_call_tool", input }, { text: "Approve it and I'll look." }] });
    /* Only a model that was told what came of the call finds this reply. */
    await setReply({ to: `"site":"${site}"`, steps: [{ text: "I couldn't look that up." }] });
    await page.goto("/");
    await page.getByPlaceholder("Ask anything").fill(question);
    await page.getByPlaceholder("Ask anything").press("Enter");
    await page.getByRole("button", { name: "Approve", exact: true }).click();
    await expect(page.getByText("I couldn't look that up.")).toBeVisible();
    await expect(page.getByText(says, { exact: true })).toBeVisible();
    await expect(page.getByText(why, { exact: true })).toBeVisible();
    await expect(page.getByText("You approved this. It ran.")).toHaveCount(0);
    await expect(page.getByText(/couldn't confirm the result/)).toHaveCount(0);
    await expect(page.getByText("Tracker answered with an error", { exact: true })).toBeVisible();
    await expect(page.getByText("Couldn't reach Tracker")).toHaveCount(0);
  }
});
