import { api } from "@whirl/backend/convex/_generated/api";

import { actAs } from "./orders/team";
import { expect, test } from "./support/fixtures";
import { OUTSIDE_URL } from "./support/server";
import { TRACKER_KEY, TRACKER_URL } from "./support/tracker";

/* An app whose own admins turned AI off in it, and later on again. */

for (const [size, viewport] of Object.entries({
  desktop: { width: 1280, height: 800 },
  phone: { width: 375, height: 812 },
})) {
  test(`on a ${size}, the chat says AI is off in the app, and works again once it's on`, async ({
    page,
    request,
    setReply,
    signIn,
  }, { project }) => {
    const where = `(${project.name} ${size})`;
    const question = `Which jobs are open today? ${where}`;
    const again = `It's on now, look again. ${where}`;
    const call = { tool: "mcp_call_tool", input: { integration: "Acme Jobs", tool: "find_assets", arguments: "{}" } };
    const answer = "I couldn't use Acme Jobs, but Shop Board has a tool that can look this up.";
    await setReply({
      to: question,
      steps: [call, call, { tool: "mcp_list_tools", input: { integration: "Shop Board" } }, { text: answer }],
    });
    await setReply({ to: again, steps: [call, { text: "Approve it and I'll look." }] });

    const person = await signIn();
    const owner = await actAs(person);
    const keys = { "Acme Jobs": `${TRACKER_KEY}-acme-${person.id}`, "Shop Board": `${TRACKER_KEY}-shop-${person.id}` };
    for (const [name, key] of Object.entries(keys)) {
      await owner.mutation(api.mcpServers.addServer, {
        name,
        url: `${TRACKER_URL}/mcp`,
        authMode: "headers",
        headers: [{ key: "Authorization", value: `Bearer ${key}` }],
      });
    }
    const secret = keys["Acme Jobs"];
    const turnAi = (on: boolean) => request.put(`${OUTSIDE_URL}/tracker/ai`, { params: { secret }, data: { on } });
    const asked = async (key: string) =>
      (await (await request.get(`${OUTSIDE_URL}/asked`, { params: { secret: key } })).json()).tracker;

    await turnAi(false);
    await page.setViewportSize(viewport);
    await page.goto("/");
    await page.getByPlaceholder("Ask anything").fill(question);
    await page.getByRole("button", { name: "Send message" }).click();
    await expect(page.getByText(answer)).toBeVisible();
    await expect(page.getByText("AI is turned off in Acme Jobs. Ask an admin there to turn it on.", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Copy message" }).last()).toBeAttached();
    for (const name of ["Retry message", "Try again", /Reconnect/, "Approve"]) {
      await expect(page.getByRole("button", { name })).toHaveCount(0);
    }
    /* The model tried twice. The app only heard the first one. */
    expect(await asked(secret)).toEqual(["initialize"]);
    expect(await asked(keys["Shop Board"])).toContain("tools/list");
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/ai-off-${size}.png` });

    await turnAi(true);
    await page.getByPlaceholder("Ask anything").fill(again);
    await page.getByRole("button", { name: "Send message" }).click();
    await page.getByRole("button", { name: "Approve", exact: true }).click();
    await expect(page.getByText("You approved this. It ran.")).toBeVisible();
    expect(await asked(secret)).toContain("tools/call");
  });
}
