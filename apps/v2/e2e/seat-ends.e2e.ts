import type { Page } from "@playwright/test";

import { PERSON_COOKIE, personCookie } from "./support/clerk-browser";
import { COMPOSIO_SIGN_IN } from "./support/composio";
import { expect, test } from "./support/fixtures";
import { baseURL, OUTSIDE_URL } from "./support/server";
import { signInPage, TRACKER_KEY, TRACKER_URL, trackerToken } from "./support/tracker";

/* When someone's place in a company ends, the apps they connected there are
   disconnected: one through Composio, a server with a key, and one they signed
   in to. They're in another company by the time a running reply needs one. */

const servers = (page: Page) =>
  page.locator("section").filter({ has: page.getByText("Custom MCP servers", { exact: true }) }).last();

async function openServers(page: Page) {
  await page.goto("/integrations");
  await page.getByRole("button", { name: /^Advanced/ }).click();
  await expect(servers(page)).toBeVisible();
}

/** Presses a button that opens a sign-in window, and allows FES AI there. */
async function allow(page: Page, press: () => Promise<void>) {
  const popups = page.waitForEvent("popup");
  await press();
  const popup = await popups;
  const closed = popup.waitForEvent("close");
  await popup.getByRole("link", { name: "Allow FES AI" }).click();
  await closed;
}

async function addServer(page: Page, name: string, signIn: () => Promise<void>) {
  const card = servers(page);
  await card.getByRole("button", { name: "Add server", exact: true }).click();
  await card.getByLabel("Name").fill(name);
  await card.getByLabel("Server URL").fill(`${TRACKER_URL}/mcp`);
  await signIn();
  await card.getByRole("button", { name: "Add server", exact: true }).click();
  await expect(card.getByRole("button", { name: `Edit ${name}` })).toBeVisible();
}

async function ask(page: Page, question: string) {
  await page.goto("/");
  await page.getByPlaceholder("Ask anything").fill(question);
  await page.getByPlaceholder("Ask anything").press("Enter");
}

test("someone removed from a team loses their app connections, also for a reply that is running", async ({
  addPerson,
  browser,
  context,
  page,
  request,
  setReply,
  signIn,
}, { project }) => {
  test.slow();
  const owner = await addPerson({ firstName: "Ana" });
  const other = await addPerson({ lastName: "Ortiz" });
  const sam = await signIn({ seat: "member", workspaceId: owner.workspaceId! });
  const key = `${TRACKER_KEY}-${sam.id}`;
  let token = "";
  const asked = async (): Promise<{ composio: string[]; tracker: string[] }> =>
    (await request.get(`${OUTSIDE_URL}/asked`, { params: { person: sam.id, secret: token } })).json();
  const pageOf = async (person: typeof owner) => {
    const theirs = await browser.newContext({ baseURL });
    await theirs.addCookies([{ name: PERSON_COOKIE, value: personCookie(person), url: baseURL }]);
    const members = await theirs.newPage();
    await members.goto("/settings/members");
    return members;
  };

  await context.route(`${COMPOSIO_SIGN_IN}/**`, (route) => {
    const back = new URL(route.request().url()).searchParams.get("back")!;
    return route.fulfill({
      contentType: "text/html",
      body: `<h1>Gmail</h1><a href="${back.replaceAll("&", "&amp;")}">Allow FES AI</a>`,
    });
  });
  await context.route(`${TRACKER_URL}/authorize?**`, (route) => {
    const address = route.request().url();
    token = trackerToken(new URL(address).searchParams.get("code_challenge")!);
    return route.fulfill({ contentType: "text/html", body: signInPage(address) });
  });

  await page.goto("/integrations");
  const connectGmail = page.getByRole("button", { name: "Connect Gmail" });
  await allow(page, () => connectGmail.click());
  await expect(connectGmail).toBeHidden();
  await openServers(page);
  await addServer(page, "Tracker", async () => {
    await servers(page).getByRole("button", { name: "Add header", exact: true }).click();
    await servers(page).getByPlaceholder("Authorization", { exact: true }).fill("Authorization");
    await servers(page).getByPlaceholder("Bearer …").fill(`Bearer ${key}`);
  });
  await addServer(page, "Sensors", () => servers(page).getByText("OAuth", { exact: true }).click());
  await allow(page, () => servers(page).getByRole("button", { name: "Connect", exact: true }).click());
  await expect(servers(page).getByText(/Connected just now$/)).toBeVisible();

  const invites = await pageOf(other);
  await invites.getByRole("form", { name: "Invite someone" }).getByLabel("Email").fill(sam.email);
  await invites.getByRole("button", { name: "Create invite link" }).click();
  await expect(invites.getByLabel("Invite link")).toBeVisible();
  const members = await pageOf(owner);
  const remove = members.getByRole("button", { name: "Remove Sam Rivera" });
  await expect(remove).toBeVisible();

  const waiting = `Which boiler is due in ${project.name}, before I go?`;
  await setReply({
    to: waiting,
    steps: [
      { tool: "mcp_call_tool", input: { integration: "Tracker", tool: "find_assets", arguments: "{}" } },
      { text: "Approve the search and I'll look." },
    ],
  });
  await ask(page, waiting);
  await expect(page.getByText("Approve the search and I'll look.")).toBeVisible();
  const chat = page.url();

  const running = `What can my apps do in ${project.name}?`;
  const list = (integration: string) => ({ tool: "mcp_list_tools", input: { integration } });
  await setReply({
    to: running,
    steps: [list("Gmail"), { ...list("Sensors"), wait: 10_000 }, { text: "Gmail answered, Sensors is gone." }],
  });
  await ask(page, running);
  await expect.poll(async () => (await asked()).composio).toContain("tools/list");
  const runningChat = page.url();

  await remove.click();
  const dialog = members.getByRole("dialog", { name: "Remove from team?" });
  await expect(dialog).toContainText("This also disconnects their apps.");
  await dialog.getByRole("button", { name: "Remove", exact: true }).click();
  await page.getByRole("button", { name: "Join Ortiz Restaurants" }).click();

  await expect.poll(async () => (await asked()).composio.slice(-3).sort()).toEqual([
    "delete the account",
    "delete the session",
    "revoke the account",
  ]);
  await expect.poll(async () => (await asked()).tracker.at(-1)).toBe("revoke");

  await page.goto(runningChat);
  await expect(page.getByText("Gmail answered, Sensors is gone.")).toBeVisible({ timeout: 30_000 });
  expect((await asked()).tracker.at(-1)).toBe("revoke");

  await page.goto(chat);
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(page.getByText(/Tracker was removed\./)).toBeVisible();

  await openServers(page);
  await expect(connectGmail).toBeVisible();
  await expect(servers(page).getByRole("button", { name: /^Edit / })).toHaveCount(0);
});
