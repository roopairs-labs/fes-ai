import { ACME_JOBS_URL, SHORTENED_JOB_ID } from "./support/acme-jobs";
import { expect, test } from "./support/fixtures";
import { OUTSIDE_URL } from "./support/server";

for (const mode of ["desktop-light", "phone-dark"] as const) {
  test(`only a same-record approved read supplies comparison values on ${mode}`, async ({
    page, request, signIn, setReply,
  }, { project }) => {
    const authorization = `Bearer ${crypto.randomUUID()}`;
    const exactAnswer = "Review the pending fixture request.";
    const read = { action: "get", jobId: 1042 };
    const write = { action: "update", jobId: 1042, changes: { status: "Ready for review" } };
    const sent = async () => {
      const response = await request.get(`${OUTSIDE_URL}/asked`, { params: { secret: authorization } });
      expect(response.ok()).toBe(true);
      return (await response.json()).acmeJobs;
    };
    const ask = async (text: string, tool: string, args: typeof read | typeof write) => {
      const question = `${text} (${project.name}, ${mode}).`;
      await setReply({
        to: question,
        steps: [
          { tool: "mcp_call_tool", input: { integration: "Acme Jobs", tool, arguments: JSON.stringify(args) } },
          { text: exactAnswer },
        ],
      });
      const input = page.getByPlaceholder("Ask anything");
      await input.fill(question);
      await input.press("Enter");
      await expect(page.getByText(exactAnswer, { exact: true }).last()).toBeVisible();
    };

    await signIn();
    await page.goto("/integrations");
    await page.getByRole("button", { name: /^Advanced/ }).click();
    const section = page.locator("section").filter({ has: page.getByText("Custom MCP servers", { exact: true }) }).last();
    await section.getByRole("button", { name: "Add server", exact: true }).click();
    await section.getByLabel("Name").fill("Acme Jobs");
    await section.getByLabel("Server URL").fill(ACME_JOBS_URL);
    await section.getByRole("button", { name: "Add header", exact: true }).click();
    await section.getByPlaceholder("Authorization", { exact: true }).fill("Authorization");
    await section.getByPlaceholder("Bearer …").fill(authorization);
    await section.getByRole("button", { name: "Add server", exact: true }).click();
    await expect(section.getByRole("button", { name: "Edit Acme Jobs" })).toBeVisible();
    if (mode === "phone-dark") {
      await page.setViewportSize({ width: 375, height: 812 });
      await page.emulateMedia({ colorScheme: "dark" });
      await page.addInitScript(() => localStorage.setItem("theme", "dark"));
    }
    await page.goto("/");

    await ask("Read job 1042", "lookup_job", read);
    expect(await sent()).toEqual([]);
    await page.getByRole("button", { name: "Approve", exact: true }).click();
    await expect(page.getByText("You approved this. It ran.", { exact: true })).toBeVisible();
    const readCall = { name: "lookup_job", arguments: read };
    expect(await sent()).toEqual([readCall]);

    const shortenedRead = { ...read, jobId: SHORTENED_JOB_ID };
    await ask("Read the shortened job", "lookup_job", shortenedRead);
    await page.getByRole("button", { name: "Approve", exact: true }).click();
    await expect(page.getByText("You approved this. It ran.", { exact: true })).toHaveCount(2);
    const reads = [readCall, { name: "lookup_job", arguments: shortenedRead }];
    expect(await sent()).toEqual(reads);
    await ask("Change the shortened job", "update_job_legacy", { ...write, jobId: SHORTENED_JOB_ID });
    const shortenedCard = page.locator("div.bg-well").filter({
      has: page.getByRole("button", { name: "Deny", exact: true }),
    }).last();
    await expect(shortenedCard.getByText("Ready for review", { exact: true })).toBeVisible();
    await expect(shortenedCard.getByText("Scheduled", { exact: true })).toHaveCount(0);
    await expect(shortenedCard.getByText(/^Values from your approved read on/)).toHaveCount(0);
    await shortenedCard.screenshot({ path: test.info().outputPath(`shortened-approved-read-${mode}.png`) });
    await shortenedCard.getByRole("button", { name: "Deny", exact: true }).click();
    await expect(page.getByText("You denied this. Nothing was sent.", { exact: true })).toHaveCount(1);
    expect(await sent()).toEqual(reads);

    await ask("Change a different job", "update_job_legacy", { ...write, jobId: 1043 });
    await expect(page.getByText(/^Values from your approved read on/)).toHaveCount(0);
    expect(await sent()).toEqual(reads);
    const pending = page.locator("div.bg-well").filter({
      has: page.getByRole("button", { name: "Deny", exact: true }),
    }).last();
    await pending.screenshot({ path: test.info().outputPath(`without-approved-read-${mode}.png`) });
    await page.getByRole("button", { name: "Deny", exact: true }).click();
    await expect(page.getByText("You denied this. Nothing was sent.", { exact: true })).toHaveCount(2);

    await ask("Change job 1042", "update_job_legacy", write);
    const provenance = page.getByText(/^Values from your approved read on/);
    await expect(provenance).toBeVisible();
    await expect(provenance.locator("time")).toHaveAttribute("datetime", /^\d{4}-\d{2}-\d{2}T/);
    await expect(page.getByText("Last read:", { exact: false })).toBeVisible();
    await expect(page.getByText("Scheduled", { exact: true })).toBeVisible();
    await expect(page.getByText("Ready for review", { exact: true }).last()).toBeVisible();
    expect(await sent()).toEqual(reads);
    const card = page.locator("div.bg-well").filter({ has: provenance }).last();
    await card.screenshot({ path: test.info().outputPath(`approved-read-${mode}.png`) });
    await page.getByRole("button", { name: "Approve", exact: true }).click();
    await expect(page.getByText("You approved this. It ran.", { exact: true })).toHaveCount(3);
    expect(await sent()).toEqual([...reads, { name: "update_job_legacy", arguments: write }]);
  });
}
