import type { Page } from "@playwright/test";
import { api } from "@whirl/backend/convex/_generated/api";

import { ACME_JOBS_URL, APPROVED_FIELDS_META } from "./support/acme-jobs";
import { interceptConvex } from "./support/convex-traffic";
import { expect, test } from "./support/fixtures";
import { OUTSIDE_URL } from "./support/server";

const proposed = { jobId: 1042, changes: { status: "Ready for review", note: "Keep the original repair notes." } };
const ready = "Review the approval card before updating job 1042.";
const evidence = process.env.PARTIAL_APPROVAL_EVIDENCE;

async function addAcmeJobs(page: Page, authorization: string) {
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
  await page.goto("/");
}

const ask = async (page: Page, question: string) => {
  const input = page.getByPlaceholder("Ask anything");
  await input.fill(question);
  await input.press("Enter");
  await expect(page.getByText(ready, { exact: true })).toBeVisible();
};

for (const [size, viewport] of Object.entries({
  desktop: { width: 1280, height: 800 },
  phone: { width: 375, height: 844 },
})) {
  for (const colorScheme of ["light", "dark"] as const) {
    test(`approve only the status on ${size} in ${colorScheme}`, async ({ page, signIn, setReply, request }, { project }) => {
      const authorization = `Bearer ${crypto.randomUUID()}`;
      const question = `Update job 1042. (${project.name}/${size}/${colorScheme})`;
      const onlyStatus = { jobId: 1042, changes: { status: "Ready for review" } };
      await page.setViewportSize(viewport);
      await page.emulateMedia({ colorScheme });
      await signIn();
      await addAcmeJobs(page, authorization);
      await setReply({
        to: question, title: "Job 1042", steps: [
          { tool: "mcp_call_tool", input: { integration: "Acme Jobs", tool: "update_job", arguments: JSON.stringify(proposed) } },
          { text: ready },
        ],
      });
      await setReply({
        to: "Confirmed changed fields",
        steps: [{ text: "Acme Jobs confirmed the status. The note was not approved." }],
      });
      await ask(page, question);

      const status = page.getByRole("checkbox", { name: "Status", exact: true });
      const note = page.getByRole("checkbox", { name: "Note", exact: true });
      await expect(status).not.toBeChecked();
      await expect(note).not.toBeChecked();
      await expect(page.getByText("Job id:", { exact: true })).toBeVisible();
      await expect(page.getByRole("checkbox")).toHaveCount(2);
      await expect(page.getByRole("button", { name: "Approve", exact: true })).toBeDisabled();
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(viewport.width);
      const sent = async () => {
        const response = await request.get(`${OUTSIDE_URL}/asked`, { params: { secret: authorization } });
        return (await response.json()).acmeJobs;
      };
      expect(await sent()).toEqual([]);
      if (evidence && project.name === "chromium") {
        await page.getByText("FES AI wants to:", { exact: true }).scrollIntoViewIfNeeded();
        await page.screenshot({ path: `${evidence}/after-${size}-${colorScheme}.png`, animations: "disabled" });
      }
      await status.focus();
      await page.keyboard.press("Space");
      await expect(page.getByRole("button", { name: "Approve 1 change" })).toBeEnabled();
      await note.check();
      await expect(page.getByRole("button", { name: "Approve 2 changes" })).toBeEnabled();
      await note.uncheck();
      await page.getByRole("button", { name: "Approve 1 change" }).click();
      await expect(page.getByText("Acme Jobs confirmed the status. The note was not approved.", { exact: true })).toBeVisible();
      expect(await sent()).toEqual([{
        name: "update_job",
        arguments: onlyStatus,
        _meta: { [APPROVED_FIELDS_META]: ["status"] },
      }]);
      const state = await request.get(`${OUTSIDE_URL}/asked`, { params: { secret: authorization } });
      expect((await state.json()).acmeJobState).toEqual({ status: "Ready for review", note: "Original repair notes." });

      await page.reload();
      await expect(page.getByText("You approved 1 of 2 changes", { exact: true })).toBeVisible();
      await expect(page.getByText("Changed", { exact: true })).toBeVisible();
      await expect(page.getByText("Not approved, left as is", { exact: true })).toBeVisible();
      if (evidence && project.name === "chromium") {
        await page.getByText("FES AI wants to:", { exact: true }).scrollIntoViewIfNeeded();
        await page.screenshot({ path: `${evidence}/saved-${size}-${colorScheme}.png`, animations: "disabled" });
      }
      expect(await sent()).toHaveLength(1);
    });
  }
}

for (const { tool, expected } of [
  { tool: "update_job_required_fields", expected: "Cancelled. Nothing was sent." },
  { tool: "update_job_no_receipt", expected: "Sent, not confirmed" },
  { tool: "update_job_legacy", expected: "You approved this. It ran." },
]) {
  test(`${tool} keeps its correct saved outcome`, async ({ page, signIn, setReply, request }, { project }) => {
    const authorization = `Bearer ${crypto.randomUUID()}`;
    const question = `Update the fixture job with ${tool} in ${project.name}.`;
    await signIn();
    await addAcmeJobs(page, authorization);
    await setReply({
      to: question,
      title: "Fixture job",
      steps: [
        { tool: "mcp_call_tool", input: { integration: "Acme Jobs", tool, arguments: JSON.stringify(proposed) } },
        { text: ready },
      ],
    });
    await ask(page, question);
    const legacy = tool === "update_job_legacy";
    if (legacy) {
      await expect(page.getByRole("checkbox")).toHaveCount(0);
      await page.getByRole("button", { name: "Approve", exact: true }).click();
    } else {
      await page.getByRole("checkbox", { name: "Status", exact: true }).check();
      await page.getByRole("button", { name: "Approve 1 change" }).click();
    }
    await expect(page.getByText(expected, { exact: true })).toBeVisible();
    const wire = await request.get(`${OUTSIDE_URL}/asked`, { params: { secret: authorization } });
    expect((await wire.json()).acmeJobs).toEqual(tool === "update_job_required_fields" ? [] : [{
      name: tool,
      arguments: legacy ? proposed : { jobId: 1042, changes: { status: "Ready for review" } },
      ...(legacy ? {} : { _meta: { [APPROVED_FIELDS_META]: ["status"] } }),
    }]);
    if (tool === "update_job_required_fields") {
      await expect(page.getByText(/required fields or input rules/)).toBeVisible();
    }
    await page.reload();
    await expect(page.getByText(expected, { exact: true })).toBeVisible();
  });
}

for (const action of ["update", "schedule"] as const) {
  test(`a shared tool uses the correct approval for ${action}`, async ({ page, signIn, setReply, request }, { project }) => {
    const authorization = `Bearer ${crypto.randomUUID()}`;
    const question = `Please ${action} the fixture job (${project.name}).`;
    const args = { action, params: { id: "Fixture42" }, body: proposed.changes };
    const scoped = action === "update";
    await page.setViewportSize(scoped ? { width: 1280, height: 800 } : { width: 375, height: 844 });
    await page.emulateMedia({ colorScheme: scoped ? "light" : "dark" });
    await signIn();
    await addAcmeJobs(page, authorization);
    await setReply({
      to: question, title: "Shared fixture tool", steps: [
        { tool: "mcp_call_tool", input: { integration: "Acme Jobs", tool: "change_job", arguments: JSON.stringify(args) } },
        { text: ready },
      ],
    });
    await ask(page, question);

    const status = page.getByRole("checkbox", { name: "Status", exact: true });
    const note = page.getByRole("checkbox", { name: "Note", exact: true });
    await expect(page.getByRole("checkbox")).toHaveCount(scoped ? 2 : 0);
    if (scoped) {
      await expect(status).not.toBeChecked();
      await expect(note).not.toBeChecked();
      await expect(page.getByRole("button", { name: "Approve", exact: true })).toBeDisabled();
    }
    const capture = async () => {
      const response = await request.get(`${OUTSIDE_URL}/asked`, { params: { secret: authorization } });
      return response.json();
    };
    expect((await capture()).acmeJobs).toEqual([]);
    if (evidence && project.name === "chromium") {
      await page.getByText("FES AI wants to:", { exact: true }).scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${evidence}/shared-tool-${action}.png`, animations: "disabled" });
    }
    if (scoped) await status.check();
    await page.getByRole("button", { name: scoped ? "Approve 1 change" : "Approve", exact: true }).click();
    await expect(page.getByText(scoped ? "Sent, not confirmed" : "You approved this. It ran.", { exact: true })).toBeVisible();
    const { acmeJobs, acmeJobState } = await capture();
    expect(acmeJobs).toEqual([{
      name: "change_job",
      arguments: scoped ? { ...args, body: { status: proposed.changes.status } } : args,
      ...(scoped ? { _meta: { [APPROVED_FIELDS_META]: ["status"] } } : {}),
    }]);
    expect(acmeJobState).toEqual({
      status: proposed.changes.status,
      note: scoped ? "Original repair notes." : proposed.changes.note,
    });
  });
}

test("two tabs can press Approve but only one field selection is used", async ({ context, page, signIn, setReply, request }, { project }) => {
  const authorization = `Bearer ${crypto.randomUUID()}`;
  const question = `Update fixture job from two tabs (${project.name}).`;
  const decision = api.agentFieldApprovals.approveFields;
  const waiting = "Nothing happens until you approve.";
  const summary = "You approved 1 of 2 changes";
  const holdReceipt = async (held: boolean) => {
    const response = await request.put(`${OUTSIDE_URL}/acme-job-receipt`, { data: { identity: authorization, held } });
    expect(response.ok()).toBe(true);
  };
  const sent = async () => {
    const response = await request.get(`${OUTSIDE_URL}/asked`, { params: { secret: authorization } });
    return (await response.json()).acmeJobs;
  };
  const firstWire = await interceptConvex(page);
  await signIn();
  await addAcmeJobs(page, authorization);
  await setReply({
    to: question, title: "Two tabs", steps: [
      { tool: "mcp_call_tool", input: { integration: "Acme Jobs", tool: "update_job", arguments: JSON.stringify(proposed) } },
      { text: ready },
    ],
  });
  await ask(page, question);
  const other = await context.newPage();
  const tabs = [page, other];
  try {
    const secondWire = await interceptConvex(other);
    await other.goto(page.url());
    for (const tab of tabs) await expect(tab.getByText(waiting, { exact: true })).toBeVisible();
    await page.getByRole("checkbox", { name: "Note", exact: true }).check();
    await other.getByRole("checkbox", { name: "Status", exact: true }).check();
    await holdReceipt(true);
    firstWire.hold(decision);
    secondWire.hold(decision);
    await Promise.all([
      page.getByRole("button", { name: "Approve 1 change" }).click(),
      other.getByRole("button", { name: "Approve 1 change" }).click(),
    ]);
    await expect.poll(() => firstWire.isHeld(decision) && secondWire.isHeld(decision)).toBe(true);
    const [first] = firstWire.sent(decision);
    const [second] = secondWire.sent(decision);
    expect(first).toEqual({ approvalId: second?.approvalId, decision: "approved", approvedFields: ["note"] });
    expect(second).toEqual({ approvalId: first?.approvalId, decision: "approved", approvedFields: ["status"] });
    firstWire.release(decision);
    secondWire.release(decision);
    await expect.poll(sent).toHaveLength(1);
    for (const tab of tabs) {
      await expect(tab.getByText(summary, { exact: true })).toBeVisible();
      await expect(tab.getByText(waiting, { exact: true })).toHaveCount(0);
      await expect(tab.getByText("Changed", { exact: true })).toHaveCount(0);
    }
    await holdReceipt(false);
    const acmeJobs = await sent();
    expect(acmeJobs).toHaveLength(1);
    const [call] = acmeJobs;
    const [selected] = call._meta[APPROVED_FIELDS_META] as ("note" | "status")[];
    expect(["status", "note"]).toContain(selected);
    expect(call.arguments).toEqual({ jobId: 1042, changes: { [selected!]: proposed.changes[selected!] } });
    for (const tab of tabs) await expect(tab.getByText("Changed", { exact: true })).toBeVisible();
    await Promise.all(tabs.map((tab) => tab.reload()));
    for (const tab of tabs) {
      await expect(tab.getByText(summary, { exact: true })).toBeVisible();
      await expect(tab.getByText(waiting, { exact: true })).toHaveCount(0);
      const row = (name: string) => tab.getByRole("listitem").filter({ has: tab.getByText(name, { exact: true }) });
      await expect(row(selected === "status" ? "Status" : "Note").getByText("Changed", { exact: true })).toBeVisible();
      await expect(row(selected === "status" ? "Note" : "Status").getByText("Not approved, left as is", { exact: true })).toBeVisible();
    }
    expect(await sent()).toHaveLength(1);
  } finally {
    await holdReceipt(false);
    await other.close();
  }
});
