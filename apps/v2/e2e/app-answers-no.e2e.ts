import { api } from "@whirl/backend/convex/_generated/api";

import { actAs } from "./orders/team";
import { expect, test } from "./support/fixtures";
import { TRACKER_KEY_NO_ASSETS, TRACKER_URL } from "./support/tracker";

/* An app that got the call and answered with an error was reached. */

for (const [size, viewport] of Object.entries({
  desktop: { width: 1280, height: 800 },
  phone: { width: 390, height: 844 },
})) {
  test(`on a ${size}, an app that answers with an error isn't called out of reach`, async ({ page, setReply, signIn }, { project }) => {
    const app = `Tracker ${project.name} ${size}`;
    const question = `Which boiler is due? (${app})`;
    await setReply({
      to: question,
      steps: [
        { tool: "mcp_call_tool", input: { integration: app, tool: "find_assets", arguments: '{"site":"Mian St"}' } },
        { text: "Approve the search and I'll look." },
      ],
    });
    await setReply({ to: `"find_assets" on ${app} itself`, steps: [{ text: "There's no site called Mian St." }] });
    const owner = await actAs(await signIn());
    await owner.mutation(api.mcpServers.addServer, {
      name: app,
      url: `${TRACKER_URL}/mcp`,
      authMode: "headers",
      headers: [{ key: "Authorization", value: `Bearer ${TRACKER_KEY_NO_ASSETS}` }],
    });

    await page.setViewportSize(viewport);
    await page.goto("/");
    await page.getByPlaceholder("Ask anything").fill(question);
    await page.getByRole("button", { name: "Send message" }).click();
    await page.getByRole("button", { name: "Approve", exact: true }).click();
    await expect(page.getByText("There's no site called Mian St.")).toBeVisible();
    await expect(page.getByText(`${app} answered with an error`)).toBeVisible();
    await expect(page.getByText(`Couldn't reach ${app}`)).toHaveCount(0);
  });
}
