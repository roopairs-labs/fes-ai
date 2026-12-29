import type { Page } from "@playwright/test";

import { expect, test } from "./support/fixtures";
import { OUTSIDE_URL } from "./support/server";
import { CHECKED_TRACKER_URL, signInPage, TRACKER_URL, trackerToken } from "./support/tracker";

/* An app that ended every sign-in when its admins turned access off and on
   again. The chat finds out before it asks the model. */

const servers = (page: Page) =>
  page.locator("section").filter({ has: page.getByText("Custom MCP servers", { exact: true }) }).last();

async function openServers(page: Page) {
  await page.goto("/integrations");
  const advanced = page.getByRole("button", { name: /^Advanced/ });
  await expect(advanced).toBeVisible();
  /* It is open already when one of the servers needs a new sign-in. */
  if ((await advanced.getAttribute("aria-expanded")) === "false") await advanced.click();
}

/** Allows FES AI on the page that the press opens. Gives back the token. */
async function allowAfter(page: Page, press: () => Promise<void>) {
  const popups = page.waitForEvent("popup");
  await press();
  const popup = await popups;
  await popup.waitForURL(`${TRACKER_URL}/authorize?**`);
  const token = trackerToken(new URL(popup.url()).searchParams.get("code_challenge")!);
  const closed = popup.waitForEvent("close");
  await popup.getByRole("link", { name: "Allow FES AI" }).click();
  await closed;
  return token;
}

async function connectAcme(page: Page) {
  await page.context().route(`${TRACKER_URL}/authorize?**`, (route) =>
    route.fulfill({ contentType: "text/html", body: signInPage(route.request().url()) }),
  );
  await openServers(page);
  await servers(page).getByRole("button", { name: "Add server", exact: true }).click();
  await servers(page).getByLabel("Name").fill("Acme Jobs");
  await servers(page).getByLabel("Server URL").fill(CHECKED_TRACKER_URL);
  await servers(page).getByText("OAuth", { exact: true }).click();
  await servers(page).getByRole("button", { name: "Add server", exact: true }).click();
  return await allowAfter(page, () => servers(page).getByRole("button", { name: "Connect Acme Jobs", exact: true }).click());
}

async function ask(page: Page, question: string) {
  await page.getByPlaceholder("Ask anything").fill(question);
  await page.getByRole("button", { name: "Send message" }).click();
}

for (const [size, viewport] of Object.entries({
  desktop: { width: 1280, height: 800 },
  phone: { width: 375, height: 812 },
})) {
  test(`on a ${size}, Reconnect comes before the reply, and the message is answered after it`, async ({
    page,
    request,
    setReply,
    signIn,
  }, { project }) => {
    const question = `Which jobs are open today? (${project.name} ${size})`;
    const answer = "Three jobs are open today.";
    await setReply({ to: question, steps: [{ text: answer }] });
    const modelCalls = async () =>
      (await (await request.get(`${OUTSIDE_URL}/replies`, { params: { to: question } })).json()).streamed;

    await signIn();
    const secret = await connectAcme(page);
    await request.delete(`${OUTSIDE_URL}/tracker/sign-in`, { params: { secret } });

    await page.setViewportSize(viewport);
    await page.goto("/");
    await ask(page, question);
    await expect(page.getByText("Acme Jobs needs you to sign in again.", { exact: true })).toBeVisible();
    await expect(page.getByText("Your message is saved. It's answered once you sign in to Acme Jobs again.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Try again" })).toHaveCount(0);
    expect(await modelCalls()).toBe(0);
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/sign-in-first-${size}.png` });

    await allowAfter(page, () => page.getByRole("button", { name: "Reconnect: Acme Jobs" }).click());
    await expect(page.getByText(answer)).toBeVisible();
    await expect(page.getByText("Acme Jobs needs you to sign in again.")).toHaveCount(0);
    await expect(page.locator("main").getByText(question, { exact: true })).toHaveCount(1);
    expect(await modelCalls()).toBe(1);
  });
}

test("the answer can come without the app, and signing in elsewhere sends nothing by itself", async ({
  page,
  request,
  setReply,
  signIn,
}, { project }) => {
  const first = `Is R-410A flammable? (${project.name})`;
  const second = `What's open in Acme Jobs? (${project.name})`;
  await setReply({ to: first, steps: [{ text: "R-410A is class A1, so it doesn't spread flame." }] });
  await setReply({ to: second, steps: [{ text: "Two jobs are open." }] });
  await signIn();
  const secret = await connectAcme(page);
  await request.delete(`${OUTSIDE_URL}/tracker/sign-in`, { params: { secret } });

  await page.goto("/");
  await ask(page, first);
  await page.getByRole("button", { name: "Answer without it" }).click();
  await expect(page.getByText("R-410A is class A1, so it doesn't spread flame.")).toBeVisible();

  await ask(page, second);
  await expect(page.getByRole("button", { name: "Answer without it" })).toBeVisible();
  const chat = page.url();
  await openServers(page);
  await allowAfter(page, () => servers(page).getByRole("button", { name: /^(Connect|Reconnect) Acme Jobs$/ }).click());

  await page.goto(chat);
  await expect(page.getByText("Acme Jobs is connected again.", { exact: true })).toBeVisible();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/sign-in-first-back.png` });
  await expect(page.getByText("Two jobs are open.")).toHaveCount(0);
  await page.getByRole("button", { name: "Answer now" }).click();
  await expect(page.getByText("Two jobs are open.")).toBeVisible();
});
