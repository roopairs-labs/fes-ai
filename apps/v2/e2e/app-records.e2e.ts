import type { Page } from "@playwright/test";
import { lockChat, PASSWORD } from "./locked/helpers";
import { expect, test } from "./support/fixtures";
import { OUTSIDE_URL } from "./support/server";
import { TRACKER_KEY, TRACKER_URL } from "./support/tracker";

test.use({ isMobile: true, hasTouch: true });

const label = "Job 1042";
const recordUrl = `${TRACKER_URL}/jobs/1042`;
const endpoint = `${TRACKER_URL}/mcp`;

function recordLink(url = recordUrl, id = "1042") {
  const params = new URLSearchParams({ endpoint, kind: "job", id, label: `Job ${id}`, url });
  return `/open-record#${params}`;
}

function recordChip(page: Page) {
  return page.getByRole("link", { name: "Open attached record: Job 1042 (opens in a new tab)" });
}

async function connectFixture(page: Page, fixtureKey: string) {
  await page.goto("/integrations");
  await page.getByRole("button", { name: /^Advanced/ }).click();
  const card = page.locator("section").filter({ has: page.getByText("Custom MCP servers", { exact: true }) }).last();
  await card.getByRole("button", { name: "Add server", exact: true }).click();
  await card.getByLabel("Name").fill("Acme Jobs");
  await card.getByLabel("Server URL").fill(endpoint);
  await card.getByRole("button", { name: "Add header", exact: true }).click();
  await card.getByPlaceholder("Authorization", { exact: true }).fill("Authorization");
  await card.getByPlaceholder("Bearer …").fill(`Bearer ${fixtureKey}`);
  await card.getByRole("button", { name: "Add server", exact: true }).click();
  await expect(card.getByRole("button", { name: "Edit Acme Jobs" })).toBeVisible();
}

async function expectFits(page: Page) {
  expect(await page.evaluate(() => {
    const root = document.documentElement;
    return root.scrollWidth - root.clientWidth;
  })).toBeLessThanOrEqual(0);
}

test("review and record link work by keyboard at 375 px; only confirmation opens an empty chat", async ({
  browserName, page, request, setReply, signIn,
}) => {
  const key = `${TRACKER_KEY}-record-${browserName}`;
  const asked = async () => (await (await request.get(`${OUTSIDE_URL}/asked?secret=${key}`)).json()).tracker;
  await signIn();
  await connectFixture(page, key);
  const before = await asked();
  await page.setViewportSize({ width: 375, height: 812 });

  await page.goto(recordLink());
  const main = page.getByRole("main");
  const start = main.getByRole("button", { name: "Start chat with record" });
  await expect(main.getByRole("heading")).toHaveText("Open a chat from a record");
  await expect(main.getByText("Acme Jobs", { exact: true })).toBeVisible();
  await expect(main.getByText(label, { exact: true })).toBeVisible();
  await expect(main.getByText(recordUrl, { exact: true })).toBeVisible();
  await expect(start).toBeInViewport({ ratio: 1 });
  await expectFits(page);
  expect(await asked()).toEqual(before);
  await main.getByRole("link", { name: "Cancel" }).click();
  await expect(page.getByPlaceholder("Ask anything")).toBeVisible();
  await expect(page.getByText("New chat", { exact: true })).toHaveCount(0);
  expect(await asked()).toEqual(before);

  await page.goto(recordLink());
  await expect(start).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(start).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/thread\/[^/]+$/);
  await expect(recordChip(page)).toBeVisible();
  await expect(recordChip(page)).toBeInViewport({ ratio: 1 });
  await expect(recordChip(page)).toHaveAttribute("href", recordUrl);
  await expect(page.getByPlaceholder("Ask anything")).toBeEmpty();
  expect(await asked()).toEqual(before);
  await expectFits(page);

  await page.reload();
  await expect(recordChip(page)).toBeVisible();
  await recordChip(page).focus();
  await expect(recordChip(page)).toBeFocused();

  const question = `What is the status of the job? (${browserName})`;
  const answer = "The job is ready for review.";
  await setReply({ to: question, steps: [{ text: answer }] });
  await page.getByPlaceholder("Ask anything").fill(question);
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByText(answer)).toBeVisible();
  const retry = page.getByRole("button", { name: "Retry message" });
  await expect(retry).toBeAttached();
  const checkedAgain = "The job is still ready for review.";
  await setReply({ to: question, steps: [{ text: checkedAgain }] });
  await retry.click();
  await expect(page.getByText(checkedAgain)).toBeVisible();
  await expect(recordChip(page)).toBeVisible();

  const ownPath = page.url();
  await page.getByRole("button", { name: "Start from here" }).click();
  await page.getByRole("menuitem", { name: "Copy to a new chat" }).click();
  await page.getByRole("dialog", { name: "Copy to a new chat?" }).getByRole("button", { name: "Copy", exact: true }).click();
  await expect(page).not.toHaveURL(ownPath);
  await expect(recordChip(page)).toBeVisible();
  await page.goto(ownPath);

  await page.getByRole("button", { name: "Share this conversation" }).click();
  await page.getByRole("button", { name: "Create link" }).click();
  const openShare = page.getByRole("button", { name: "Open", exact: true });
  await expect(openShare).toHaveAttribute("href", /^\/share\//);
  const sharedPath = await openShare.getAttribute("href");
  expect(sharedPath).toMatch(/^\/share\//);
  await page.goto(sharedPath!);
  await expect(page.getByText(checkedAgain)).toBeVisible();
  await expect(recordChip(page)).toHaveCount(0);
  await expect(page.getByText(label, { exact: true })).toHaveCount(0);

  await page.goto(ownPath);
  await expect(recordChip(page)).toBeVisible();
  await lockChat(page);
  await expect(recordChip(page)).toBeVisible();
  await page.reload();
  await expect(page.getByRole("button", { name: "Unlock", exact: true })).toBeVisible();
  await expect(recordChip(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Unlock", exact: true }).click();
  const unlock = page.getByRole("dialog", { name: "Unlock this chat" });
  await unlock.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await unlock.getByRole("button", { name: "Unlock", exact: true }).click();
  await expect(recordChip(page)).toBeVisible();
});

test("a missing connection and a mismatched record address cannot be attached", async ({ page, signIn }) => {
  await signIn();
  await page.goto(recordLink());
  const main = page.getByRole("main");
  await expect(main.getByRole("alert")).toContainText("You don't have an active connection");
  await expect(main.getByRole("button", { name: "Start chat with record" })).toHaveCount(0);
  await page.goto(recordLink("https://other.e2e.invalid/jobs/1042"));
  await expect(main.getByRole("alert")).toContainText("doesn't match");
  await page.goto(recordLink("javascript:void(0)"));
  await expect(main.getByRole("alert")).toContainText("invalid");
});

test("two windows send from their own record, and retry uses that same record", async ({
  browserName, context, page, setReply, signIn,
}) => {
  await signIn();
  await connectFixture(page, `${TRACKER_KEY}-records-pair-${browserName}`);
  const other = await context.newPage();
  const scenes = [
    { tab: page, id: "1042" },
    { tab: other, id: "2098" },
  ];
  await Promise.all(scenes.map(async ({ tab, id }) => {
    const question = `Review the attached record for window ${id} (${browserName})`;
    await setReply({ to: question, expectedRecordId: id, steps: [{ text: `Reviewed job ${id}.` }] });
    await tab.goto(recordLink(`${TRACKER_URL}/jobs/${id}`, id));
    await tab.getByRole("button", { name: "Start chat with record" }).click();
    await expect(tab.getByRole("link", { name: `Open attached record: Job ${id} (opens in a new tab)` })).toBeVisible();
    await tab.getByPlaceholder("Ask anything").fill(question);
  }));
  await Promise.all(scenes.map(async ({ tab }) => {
    await tab.getByRole("button", { name: "Send message" }).click();
  }));
  await Promise.all(scenes.map(async ({ tab, id }) => {
    await expect(tab.getByText(`Reviewed job ${id}.`)).toBeVisible();
  }));
  await setReply({
    to: `Review the attached record for window 1042 (${browserName})`,
    expectedRecordId: "1042",
    steps: [{ text: "Reviewed the first job again." }],
  });
  await page.getByRole("button", { name: "Retry message" }).click();
  await expect(page.getByText("Reviewed the first job again.")).toBeVisible();
  await expect(other.getByText("Reviewed job 2098.")).toBeVisible();
});
