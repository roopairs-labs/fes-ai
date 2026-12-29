import { ACME_JOBS_URL } from "./support/acme-jobs";
import { expect, test } from "./support/fixtures";
import { OUTSIDE_URL } from "./support/server";

for (const flag of ["preview", "dryRun"] as const) {
  test(`a write with ${flag} still waits for approval before reaching the app`, async ({ page, request, signIn, setReply }, { project }) => {
    const authorization = `Bearer ${crypto.randomUUID()}`;
    const question = `Run a ${flag} of updating fixture job 1042 (${project.name}).`;
    const args = { jobId: 1042, changes: { status: "Ready for review" }, [flag]: true };
    const tool = "update_job_legacy";
    const ready = "Review this fixture job update before sending it.";
    const sent = async () => {
      const response = await request.get(`${OUTSIDE_URL}/asked`, { params: { secret: authorization } });
      expect(response.ok()).toBe(true);
      return (await response.json()).acmeJobs;
    };

    await signIn();
    await page.goto("/integrations");
    await page.getByRole("button", { name: /^Advanced/ }).click();
    const servers = page.locator("section").filter({ has: page.getByText("Custom MCP servers", { exact: true }) }).last();
    await servers.getByRole("button", { name: "Add server", exact: true }).click();
    await servers.getByLabel("Name").fill("Acme Jobs");
    await servers.getByLabel("Server URL").fill(ACME_JOBS_URL);
    await servers.getByRole("button", { name: "Add header", exact: true }).click();
    await servers.getByPlaceholder("Authorization", { exact: true }).fill("Authorization");
    await servers.getByPlaceholder("Bearer …").fill(authorization);
    await servers.getByRole("button", { name: "Add server", exact: true }).click();
    await expect(servers.getByRole("button", { name: "Edit Acme Jobs" })).toBeVisible();

    await setReply({
      to: question,
      steps: [
        { tool: "mcp_call_tool", input: { integration: "Acme Jobs", tool, arguments: JSON.stringify(args) } },
        { text: ready },
      ],
    });
    await page.goto("/");
    const input = page.getByPlaceholder("Ask anything");
    await input.fill(question);
    await input.press("Enter");
    await expect(page.getByText(ready, { exact: true })).toBeVisible();
    expect(await sent()).toEqual([]);
    await expect(page.getByText("Nothing happens until you approve.", { exact: true })).toBeVisible();

    await page.getByRole("button", { name: "Approve", exact: true }).click();
    await expect(page.getByText("You approved this. It ran.", { exact: true })).toBeVisible();
    expect(await sent()).toEqual([{ name: tool, arguments: args }]);
  });
}
