import { expect, test } from "./support/fixtures";
import { OUTSIDE_URL } from "./support/server";
import { TRACKER_KEY, TRACKER_URL } from "./support/tracker";

const note = `${"Keep job 1042 in review until the work is checked. ".repeat(100)}End of note for job 1042.`;
const fields = {
  jobId: 1042,
  status: "Ready for review",
  note,
  changes: { schedule: { shifts: [{ timing: { window: { startAt: "08:30" } } }] } },
  unknownFlag: false,
};

for (const [size, viewport] of Object.entries({
  desktop: { width: 1280, height: 800 },
  phone: { width: 375, height: 844 },
})) {
  test(`an approval exposes every field and works by keyboard on ${size}`, async ({ page, signIn, setReply, request }, { project }) => {
    const question = `Review job 1042. (${project.name}, ${size})`;
    const fixtureKey = `${TRACKER_KEY}-${crypto.randomUUID()}`;
    await signIn();
    await page.setViewportSize(viewport);
    await page.goto("/integrations");
    await page.getByRole("button", { name: /^Advanced/ }).click();
    const servers = page.locator("section").filter({ has: page.getByText("Custom MCP servers", { exact: true }) }).last();
    await servers.getByRole("button", { name: "Add server", exact: true }).click();
    await servers.getByLabel("Name").fill("Field Book");
    await servers.getByLabel("Server URL").fill(`${TRACKER_URL}/mcp`);
    await servers.getByRole("button", { name: "Add header", exact: true }).click();
    await servers.getByPlaceholder("Authorization", { exact: true }).fill("Authorization");
    await servers.getByPlaceholder("Bearer …").fill(`Bearer ${fixtureKey}`);
    await servers.getByRole("button", { name: "Add server", exact: true }).click();
    await expect(servers.getByRole("button", { name: "Edit Field Book" })).toBeVisible();

    await setReply({
      to: question,
      title: "Job 1042",
      steps: [
        { tool: "mcp_call_tool", input: { integration: "Field Book", tool: "find_assets", arguments: JSON.stringify(fields) } },
        { text: "Review the approval card for job 1042." },
      ],
    });
    await setReply({
      to: 'FES AI runs "find_assets" on Field Book itself.',
      steps: [{ text: "The request for job 1042 ran." }],
    });
    await page.goto("/");
    await page.getByPlaceholder("Ask anything").fill(question);
    await page.getByPlaceholder("Ask anything").press("Enter");
    await expect(page.getByText("Review the approval card for job 1042.", { exact: true })).toBeVisible();

    const approve = page.getByRole("button", { name: "Approve", exact: true });
    await expect(approve).toBeVisible();
    const evidence = process.env.APPROVAL_EVIDENCE;
    if (evidence && project.name === "chromium") {
      await page.getByText("FES AI wants to:", { exact: true }).scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${evidence}/${size}.png`, animations: "disabled" });
    }

    await expect(page.getByText("Job id:", { exact: true })).toBeVisible();
    await expect(page.getByText("Unknown flag:", { exact: true })).toBeVisible();
    await expect(page.getByText("Start at:", { exact: true })).toBeVisible();
    const value = page.getByRole("region", { name: "Note" });
    await expect(value).toHaveText(note);
    await value.focus();
    await page.keyboard.press("End");
    await expect.poll(() => value.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);

    const details = page.getByRole("button", { name: "Show details" });
    await page.keyboard.press("Tab");
    await expect(details).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByText("Runs find_assets on Field Book with:")).toBeVisible();
    await expect(page.getByRole("button", { name: "Hide details" })).toBeFocused();
    await page.keyboard.press("Space");
    await expect(details).toHaveAttribute("aria-expanded", "false");
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(viewport.width);

    const sent = async () => {
      const response = await request.get(`${OUTSIDE_URL}/asked`, { params: { secret: fixtureKey } });
      return (await response.json()).tracker.filter((method: string) => method === "tools/call");
    };
    expect(await sent()).toEqual([]);
    await page.keyboard.press("Tab");
    await expect(approve).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByText("You approved this. It ran.")).toBeVisible();
    await expect(page.getByText("The request for job 1042 ran.", { exact: true })).toBeVisible();
    expect(await sent()).toEqual(["tools/call"]);

    await page.reload();
    await expect(page.getByText("You approved this. It ran.")).toBeVisible();
    await expect(page.getByRole("region", { name: "Note" })).toHaveText(note);
    await expect(approve).toHaveCount(0);
  });
}
