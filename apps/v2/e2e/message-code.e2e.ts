import { expect, test } from "@playwright/test";
import { api } from "@whirl/backend/convex/_generated/api";
import { getFunctionName } from "convex/server";

import type { SharedThreadPayload } from "../lib/thread-transcript";
import { onLateCode } from "./support/late-code";
import { SIGNED_OUT, visitSignedOut } from "./support/signed-out";

/* What draws a chat's messages is not in the first load (lib/on-demand.ts).
   A shared chat on a site open to everyone is the one chat a signed-out
   visitor can read, so these need no account and no backend. */

const CHAT = "/share/late-code";
const FIRST_MESSAGE = "My fryer will not heat";
const CHECKLIST = "Fryer checklist";

const ANYONE: typeof SIGNED_OUT = { ...SIGNED_OUT, mode: "public" };

const SHARED: SharedThreadPayload = {
  title: "Cold fryer",
  messages: [
    { id: "1", role: "user", content: FIRST_MESSAGE, createdAt: 1, artifacts: [], images: [] },
    {
      id: "2",
      role: "assistant",
      content: "Check the **gas valve** first.",
      createdAt: 2,
      artifacts: [{ kind: "document", refId: "1", op: "create", editCount: null, contentOffset: null }],
      images: [],
    },
  ],
  documents: {
    "1": { title: CHECKLIST, content: "Turn off the gas.", format: "markdown", fileName: null, language: null, shortId: null },
  },
  visualizations: {},
};

test.beforeEach(({ page }) =>
  visitSignedOut(page, {
    [getFunctionName(api.membership.access.me)]: ANYONE,
    [getFunctionName(api.threads.getSharedThread)]: SHARED,
  }),
);

test("a chat waits behind one spinner for the code that draws it", async ({ page }) => {
  let arrive = () => {};
  const arrival = new Promise<void>((resolve) => (arrive = resolve));
  await onLateCode(page, CHAT, async (route) => {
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
  await onLateCode(page, CHAT, (route) => (missing ? route.abort() : route.continue()));

  await page.goto(CHAT);
  await expect(page.getByText("Something went wrong loading this page.")).toBeVisible();
  missing = false;
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByText(FIRST_MESSAGE)).toBeVisible();
});

test("a Word download whose code can't load says it failed", async ({ page }) => {
  await page.goto(CHAT);
  await page.getByRole("button", { name: CHECKLIST }).click();
  const download = page.getByRole("button", { name: "Download document" });
  await expect(download).toBeVisible();

  await onLateCode(page, CHAT, (route) => route.abort());
  await download.click();
  await page.getByRole("menuitem", { name: "Word" }).click();
  await expect(page.getByText("Download failed. Reload and try again.")).toBeVisible();
});
