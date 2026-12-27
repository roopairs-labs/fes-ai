import { expect, test, type Page, type Route } from "@playwright/test";
import { api } from "@whirl/backend/convex/_generated/api";
import { getFunctionName, type FunctionReturnType } from "convex/server";

import type { SharedThreadPayload } from "../lib/thread-transcript";
import { visitSignedOut } from "./support/signed-out";

/* What draws a chat's messages is not in the first load (lib/on-demand.ts).
   A shared chat on a site open to everyone is the one chat a signed-out
   visitor can read, so these need no account and no backend. */

const CHAT = "/share/late-code";
const FIRST_MESSAGE = "My fryer will not heat";

const ANYONE: FunctionReturnType<typeof api.membership.access.me> = {
  signedIn: false,
  mode: "public",
  platformAdmin: false,
  member: null,
  pendingRequest: null,
};

const SHARED: SharedThreadPayload = {
  title: "Cold fryer",
  messages: [
    { id: "1", role: "user", content: FIRST_MESSAGE, createdAt: 1, artifacts: [], images: [] },
    { id: "2", role: "assistant", content: "Check the **gas valve** first.", createdAt: 2, artifacts: [], images: [] },
  ],
  documents: {},
  visualizations: {},
};

test.beforeEach(({ page }) =>
  visitSignedOut(page, {
    [getFunctionName(api.membership.access.me)]: ANYONE,
    [getFunctionName(api.threads.getSharedThread)]: SHARED,
  }),
);

/** Hands `handle` every script and stylesheet the page asks for later than
 *  its own HTML does. */
async function onLateCode(page: Page, handle: (route: Route) => Promise<void>) {
  const html = await (await page.request.get(CHAT)).text();
  await page.route("**/_next/static/**", (route) =>
    html.includes(new URL(route.request().url()).pathname) ? route.continue() : handle(route),
  );
}

test("a chat waits behind one spinner for the code that draws it", async ({ page }) => {
  let arrive = () => {};
  const arrival = new Promise<void>((resolve) => (arrive = resolve));
  await onLateCode(page, async (route) => {
    await arrival;
    await route.continue();
  });

  // Held code can hold up the page's load event, which goto waits for.
  await page.goto(CHAT, { waitUntil: "commit" });
  // The chat itself is in, so its code is all that is missing.
  await expect(page).toHaveTitle(`${SHARED.title} · FES AI`);
  const spinner = page.locator(".animate-spin");
  await expect(spinner).toHaveCount(1);
  arrive();
  await expect(page.getByText(FIRST_MESSAGE)).toBeVisible();
  await expect(spinner).toHaveCount(0);
});

test("code that can't load ends in a way back, not an endless spinner", async ({ page }) => {
  let missing = true;
  await onLateCode(page, (route) => (missing ? route.abort() : route.continue()));

  await page.goto(CHAT);
  await expect(page.getByText("Something went wrong loading this page.")).toBeVisible();
  missing = false;
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByText(FIRST_MESSAGE)).toBeVisible();
});
