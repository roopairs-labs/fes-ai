import { api } from "@whirl/backend/convex/_generated/api";

import { actAs } from "./orders/team";
import { expect, test } from "./support/fixtures";
import { TRACKER_KEY, TRACKER_URL } from "./support/tracker";

test("a quick double press on an approval card leaves no Quote button behind", async ({ page, setReply, signIn }, { project }) => {
  const ask = `Which boiler is due? (${project.name})`;
  const call = { integration: "Tracker", tool: "find_assets", arguments: "{}" };
  await setReply({ to: ask, steps: [{ tool: "mcp_call_tool", input: call }, { text: "Approve the search and I'll look." }] });
  const owner = await actAs(await signIn());
  await owner.mutation(api.mcpServers.addServer, {
    name: "Tracker",
    url: `${TRACKER_URL}/mcp`,
    headers: [{ key: "Authorization", value: `Bearer ${TRACKER_KEY}` }],
  });
  await page.goto("/");
  await page.getByPlaceholder("Ask anything").fill(ask);
  await page.getByPlaceholder("Ask anything").press("Enter");
  const reply = page.getByText("Approve the search and I'll look.");
  await expect(reply).toBeVisible();

  const quote = page.getByRole("button", { name: "Quote", exact: true });
  await page.getByRole("button", { name: "Deny" }).dblclick();
  await expect(page.getByText("You denied this. Nothing was sent.")).toBeVisible();
  await expect(quote).toHaveCount(0);

  // With the card answered, what was written under it is closed until asked for.
  await page.getByRole("button", { name: "Show what was written while waiting" }).click();
  await reply.dblclick({ position: { x: 20, y: 10 } });
  await expect(quote).toBeVisible();
});
