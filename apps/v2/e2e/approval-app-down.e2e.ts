import { api } from "@whirl/backend/convex/_generated/api";

import { actAs } from "./orders/team";
import { expect, test } from "./support/fixtures";
import { OUTSIDE_URL } from "./support/server";
import { TRACKER_KEY, TRACKER_URL } from "./support/tracker";

/* An app that went down between asking for an approval and getting it. */

for (const [size, viewport] of Object.entries({
  desktop: { width: 1280, height: 800 },
  phone: { width: 390, height: 844 },
})) {
  test(`on a ${size}, the card says the app couldn't be reached`, async ({ page, request, setReply, signIn }, { project }) => {
    const app = `Tracker ${project.name} ${size}`;
    const question = `Which boiler is due? (${app})`;
    await setReply({
      to: question,
      steps: [
        { tool: "mcp_call_tool", input: { integration: app, tool: "find_assets", arguments: '{"site":"Main St"}' } },
        { text: "Approve the search and I'll look." },
      ],
    });
    await setReply({ to: `"find_assets" on ${app} itself`, steps: [{ text: "I couldn't look it up." }] });
    const person = await signIn();
    const key = `${TRACKER_KEY}-${person.id}`;
    const owner = await actAs(person);
    await owner.mutation(api.mcpServers.addServer, {
      name: app,
      url: `${TRACKER_URL}/mcp`,
      authMode: "headers",
      headers: [{ key: "Authorization", value: `Bearer ${key}` }],
    });

    await page.setViewportSize(viewport);
    await page.goto("/");
    await page.getByPlaceholder("Ask anything").fill(question);
    await page.getByRole("button", { name: "Send message" }).click();
    await expect(page.getByRole("button", { name: "Approve", exact: true })).toBeVisible();
    await request.delete(`${OUTSIDE_URL}/tracker`, { params: { secret: key } });
    await page.getByRole("button", { name: "Approve", exact: true }).click();
    await expect(page.getByText("I couldn't look it up.")).toBeVisible();
    await expect(page.getByText(`${app} couldn't be reached. Ask again if you still want it.`)).toBeVisible();
    await expect(page.getByText("The reply ended before it ran.")).toHaveCount(0);
    await expect(page.getByText(`Couldn't reach ${app}`, { exact: true })).toBeVisible();
  });
}
