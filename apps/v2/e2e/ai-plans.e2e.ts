import type { APIRequestContext, Page } from "@playwright/test";

import { api } from "@whirl/backend/convex/_generated/api";

import { interceptConvex } from "./support/convex-traffic";
import { expect, test } from "./support/fixtures";
import type { PlanSignIn } from "./support/plans";
import { OUTSIDE_URL } from "./support/server";

test.skip(process.env.E2E_AI_PLANS !== "on", "Needs E2E_AI_PLANS=on, so that there is a plan to connect.");

/* One after the other: a slow start is for whoever asks the provider next. */
test.describe.configure({ mode: "default" });

const NOTICE =
  "This is a gray area. FES AI isn't an official partner of ChatGPT, and OpenAI could block this or limit your account. It uses your own plan, and you can disconnect any time. OpenAI's page will name Codex, its own tool, instead of FES AI. Your messages go to ChatGPT under your own account's privacy settings.";

const plan = (page: Page, name: string) => page.getByRole("group", { name: `${name} plan` });
const notice = (page: Page, name: string) => page.getByRole("dialog", { name: `Connect your ${name} plan` });
const codeOf = (page: Page, name: string) => plan(page, name).getByRole("textbox", { name: `Your ${name} code` });

async function open(page: Page) {
  await page.goto("/settings/models");
  await expect(plan(page, "ChatGPT")).toContainText("Not connected");
}

/** Agrees to the notice and waits for the code. */
async function start(page: Page, name: string, button = `Connect ${name}`) {
  await plan(page, name).getByRole("button", { name: button }).click();
  await notice(page, name).getByRole("checkbox").check();
  await notice(page, name).getByRole("button", { name: "Continue" }).click();
  await expect(codeOf(page, name)).toBeVisible();
  return await codeOf(page, name).inputValue();
}

/** What the person did on the provider's page. */
const decide = (request: APIRequestContext, data: PlanSignIn) => request.put(`${OUTSIDE_URL}/plans`, { data });

/** What our server has asked the provider about this code. */
async function asked(request: APIRequestContext, code: string): Promise<string[]> {
  const response = await request.get(`${OUTSIDE_URL}/asked`, { params: { code } });
  return (await response.json()).plans;
}

/** Everything the page asks for from here on: requests, and messages to Convex
 *  that start something. The app's own log shipping doesn't count. */
function watch(page: Page, sockets: ((heard: string[]) => void)[]) {
  const heard: string[] = [];
  sockets.push((sent) => heard.push(...sent));
  page.on("request", (request) => {
    if (!request.url().endsWith("/api/axiom")) heard.push(request.url());
  });
  return heard;
}

function listenToConvex(page: Page) {
  const listeners: ((heard: string[]) => void)[] = [];
  page.on("websocket", (socket) =>
    socket.on("framesent", ({ payload }) => {
      const text = String(payload);
      if (/"type":"(Action|Mutation|ModifyQuerySet)"/.test(text)) listeners.forEach((hear) => hear([text]));
    }),
  );
  return listeners;
}

test("the notice comes first, and nothing is asked until Continue", async ({ page, signIn }) => {
  const sockets = listenToConvex(page);
  await signIn();
  await open(page);

  const connect = plan(page, "ChatGPT").getByRole("button", { name: "Connect ChatGPT" });
  await page.waitForLoadState("networkidle");
  await connect.focus();
  const heard = watch(page, sockets);
  await page.keyboard.press("Enter");

  const dialog = notice(page, "ChatGPT");
  const box = dialog.getByRole("checkbox", { name: "I've read this and want to connect my ChatGPT plan." });
  await expect(dialog).toHaveAccessibleDescription(NOTICE);
  await expect(box).toBeFocused();
  await expect(dialog.getByRole("button", { name: "Continue" })).toBeDisabled();
  expect(heard).toEqual([]);

  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(connect).toBeFocused();
  expect(heard.join()).not.toContain("aiPlans/signIn:connect");

  /* Without the mouse: tick, Tab to Continue, press. */
  await page.keyboard.press("Enter");
  await expect(box).toBeFocused();
  await page.keyboard.press("Space");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(dialog.getByRole("button", { name: "Continue" })).toBeFocused();
  await page.keyboard.press("Enter");

  await expect(dialog).toBeHidden();
  await expect(codeOf(page, "ChatGPT")).toBeFocused();
  const code = await codeOf(page, "ChatGPT").inputValue();
  await expect(plan(page, "ChatGPT").getByRole("status")).toContainText(code.split("").join(" "));
  expect(heard.join()).toContain("aiPlans/signIn:connect");
});

test("connecting in one tab updates the other, and Disconnect takes it away", async ({ page, context, signIn, request }) => {
  await signIn();
  await open(page);
  const other = await context.newPage();
  await open(other);

  const code = await start(page, "ChatGPT");
  await expect(codeOf(other, "ChatGPT")).toHaveValue(code);

  /* Leaving Settings mid sign-in loses nothing. */
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(plan(page, "ChatGPT")).toBeHidden();
  await decide(request, { code, says: "approved" });
  await expect(plan(other, "ChatGPT")).toContainText("Connected · Plus");
  await page.goBack();
  await expect(plan(page, "ChatGPT")).toContainText("Connected · Plus");

  await plan(page, "ChatGPT").getByRole("button", { name: "Disconnect ChatGPT" }).click();
  await plan(page, "ChatGPT").getByRole("button", { name: "Disconnect?" }).click();
  for (const tab of [page, other]) await expect(plan(tab, "ChatGPT")).toContainText("Not connected");
});

test("the browser never polls, and Cancel ends the asking", async ({ page, signIn, request }) => {
  const sockets = listenToConvex(page);
  await signIn();
  await open(page);
  const code = await start(page, "Grok");
  await page.waitForLoadState("networkidle");

  const whileWaiting = watch(page, sockets);
  await expect.poll(async () => (await asked(request, code)).length, { timeout: 30_000 }).toBeGreaterThanOrEqual(2);
  expect(whileWaiting).toEqual([]);

  await plan(page, "Grok").getByRole("button", { name: "Cancel" }).click();
  await expect(plan(page, "Grok")).toContainText("Not connected");
  await expect(plan(page, "Grok").getByRole("button", { name: "Connect Grok" })).toBeFocused();
  await page.waitForLoadState("networkidle");

  const afterwards = watch(page, sockets);
  const polls = (await asked(request, code)).length;
  /* The provider is asked every five seconds while a sign-in waits. */
  await page.waitForTimeout(11_000);
  expect((await asked(request, code)).length).toBeLessThanOrEqual(polls + 1);
  expect(afterwards).toEqual([]);
});

/** Whether this name's code has been on the page at all since. */
async function watchForCode(page: Page, name: string) {
  await page.evaluate((label) => {
    const seen = window as unknown as { sawCode: boolean };
    const look = () => {
      seen.sawCode ||= document.querySelector(`input[aria-label="${label}"]`) !== null;
    };
    seen.sawCode = false;
    look();
    new MutationObserver(look).observe(document.body, { childList: true, subtree: true, attributes: true });
  }, `Your ${name} code`);
  return () => page.evaluate(() => (window as unknown as { sawCode: boolean }).sawCode);
}

test.describe("while the provider is slow to start", () => {
  const SLOW_MS = 3_000;

  async function startSlowly(page: Page, request: APIRequestContext) {
    await request.put(`${OUTSIDE_URL}/plans/slow`, { data: { provider: "claude", ms: SLOW_MS } });
    await plan(page, "Claude").getByRole("button", { name: "Connect Claude" }).click();
    await notice(page, "Claude").getByRole("checkbox").check();
    await notice(page, "Claude").getByRole("button", { name: "Continue" }).click();
    await expect(notice(page, "Claude").getByRole("button", { name: "Starting…" })).toBeVisible();
  }

  for (const [how, close] of [
    ["Cancel", (page: Page) => notice(page, "Claude").getByRole("button", { name: "Cancel" }).click()],
    ["Escape", (page: Page) => page.keyboard.press("Escape")],
  ] as const) {
    test(`${how} ends the sign-in, and no code turns up later`, async ({ page, context, signIn, request }) => {
      await signIn();
      await open(page);
      const other = await context.newPage();
      await open(other);
      await startSlowly(page, request);
      const sawCode = await watchForCode(page, "Claude");
      await close(page);
      await expect(notice(page, "Claude")).toBeHidden();
      await expect(plan(page, "Claude")).toContainText("Not connected");

      await page.waitForTimeout(SLOW_MS + 2_000);
      expect(await sawCode()).toBe(false);
      for (const tab of [page, other]) await expect(plan(tab, "Claude")).toContainText("Not connected");
      await page.reload();
      await expect(plan(page, "Claude")).toContainText("Not connected");
    });
  }

  test("Cancel leaves a sign-in that another tab started meanwhile", async ({ page, context, signIn, request }) => {
    await signIn();
    await open(page);
    const other = await context.newPage();
    await open(other);

    await startSlowly(page, request);
    await notice(page, "Claude").getByRole("button", { name: "Cancel" }).click();
    const code = await start(other, "Claude");
    /* By now the slow one has started too. */
    await page.waitForTimeout(SLOW_MS + 1_000);
    for (const tab of [page, other]) {
      await tab.reload();
      await expect(codeOf(tab, "Claude")).toHaveValue(code);
    }
  });

  test("a Cancel that comes late doesn't end another tab's sign-in", async ({ page, context, signIn }) => {
    const { connect, cancel } = api.aiPlans.signIn;
    const convex = await interceptConvex(page);
    await signIn();
    await open(page);
    const other = await context.newPage();
    await open(other);

    convex.hold(connect);
    await plan(page, "Claude").getByRole("button", { name: "Connect Claude" }).click();
    await notice(page, "Claude").getByRole("checkbox").check();
    await notice(page, "Claude").getByRole("button", { name: "Continue" }).click();
    await expect.poll(() => convex.isHeld(connect)).toBe(true);
    const given = await codeOf(other, "Claude").inputValue();
    await notice(page, "Claude").getByRole("button", { name: "Cancel" }).click();

    await plan(other, "Claude").getByRole("button", { name: "Cancel" }).click();
    const code = await start(other, "Claude");
    expect(code).not.toBe(given);
    convex.release(connect);
    await expect.poll(() => convex.isAnswered(cancel)).toBe(true);
    await other.reload();
    await expect(codeOf(other, "Claude")).toHaveValue(code);
  });

  test("starting again right after Cancel gives one code, and it stays", async ({ page, signIn, request }) => {
    await signIn();
    await open(page);
    await startSlowly(page, request);
    await notice(page, "Claude").getByRole("button", { name: "Cancel" }).click();
    await expect(notice(page, "Claude")).toBeHidden();

    const code = await start(page, "Claude");
    await page.waitForTimeout(2_000);
    await expect(codeOf(page, "Claude")).toHaveValue(code);
    await request.put(`${OUTSIDE_URL}/plans`, { data: { code, says: "approved" } });
    await expect(plan(page, "Claude")).toContainText("Connected · Plus");
  });
});

test("a sign-in that fails says why, and can be tried again", async ({ page, signIn, request }) => {
  await signIn();
  await open(page);

  const code = await start(page, "ChatGPT");
  await decide(request, { code, says: "access_denied" });
  await expect(plan(page, "ChatGPT")).toContainText("Sign-in failed. ChatGPT didn't approve the sign-in.");

  const next = await start(page, "ChatGPT", "Try again with ChatGPT");
  expect(next).not.toBe(code);
  await decide(request, { code: next, says: "expired_token" });
  await expect(plan(page, "ChatGPT")).toContainText("The code ran out before you signed in.");
});

/* All of it. A position between two pixels reads as 0.9999998. */
const WHOLE = 0.999;

test.describe("on a phone", () => {
  test.use({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true });

  test("the notice and the code fit the screen", async ({ page, signIn }) => {
    await signIn();
    await open(page);
    const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

    await plan(page, "Claude").getByRole("button", { name: "Connect Claude" }).tap();
    const dialog = notice(page, "Claude");
    await expect(dialog.getByRole("button", { name: "Continue" })).toBeInViewport({ ratio: WHOLE });
    await expect(dialog.getByRole("checkbox")).toBeInViewport({ ratio: WHOLE });
    await dialog.getByRole("checkbox").check();
    await dialog.getByRole("button", { name: "Continue" }).tap();

    for (const control of [
      codeOf(page, "Claude"),
      plan(page, "Claude").getByRole("button", { name: "Copy" }),
      plan(page, "Claude").getByRole("button", { name: "Cancel" }),
      plan(page, "Claude").getByRole("link", { name: "Open sign-in page" }),
    ]) {
      await expect(control).toBeInViewport({ ratio: WHOLE });
    }
    expect(await fits()).toBe(true);
  });
});
