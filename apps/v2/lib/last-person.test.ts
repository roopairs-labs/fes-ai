// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import type { PostHog } from "posthog-js";

import { storageInTest } from "./storage-in-test";

const LAST_PERSON = "thread-list:last-user";
const PH_KEY = "ph_token_posthog";

/** What PostHog does on a reset, for the test that has it on the page. */
let reset: (() => void) | null = null;
const analytics = { ...(await import("./posthog")) };
mock.module("./posthog", () => ({
  ...analytics,
  withPostHog: (report: (posthog: PostHog) => void) =>
    reset ? report({ reset } as unknown as PostHog) : analytics.withPostHog(report),
}));

const { forgetLastPerson } = await import("./last-person");

/* Every key the app saves in a browser today, and Clerk's own from its script
   (6.50.6). */
const GOES = [
  "thread-list:dana", "thread-list:finished", "thread-messages:index", "thread-messages:c1", "locked-threads",
  "sidebar-folders-collapsed", "integrations-store", "integrations-installed", "skills-store", "skills-installed",
  "plan-summary:dana", "usage-summary:dana", "model-favorites", "model-catalog", "tier-access", "composer-model",
  "composer-model-explicit", "composer-search", "composer-thinking", PH_KEY, "saved-by-a-later-version",
];
const STAYS = [
  "theme", "accent", "canvas-tint", "units", "sidebar-collapsed", "sidebar-width", "document-panel-width",
  "announcement:open-source", "show-stats", "ask-before-big-paste", "home-suggestions", "module-setup-dismissed:dana:w1",
  "unsent-deletes:dana", "funnel:paid:dana", "__clerk_environment", "__clerk_protect_pid", "clerk_telemetry_throttler",
  "browser-tabs-lock-key-clerk.lock.refreshSessionToken",
];
const TAB_GOES = ["whirl:composer-prefill", "fes:auth-return-to"];
const TAB_STAYS = ["fes:unconfirmed-orders:w1:dana", "funnel:visitor-landed"];

let saved: ReturnType<typeof storageInTest>;
beforeEach(() => {
  saved = storageInTest();
});
afterEach(() => {
  reset = null;
  saved.restore();
});

describe("what the last person saved in this browser", () => {
  beforeEach(() => {
    for (const key of [...GOES, ...STAYS]) saved.local.setItem(key, "1");
    for (const key of [...TAB_GOES, ...TAB_STAYS]) saved.session.setItem(key, "1");
    saved.local.setItem(LAST_PERSON, "dana");
  });

  test("goes when nobody is signed in any more", () => {
    forgetLastPerson(null);
    expect(saved.local.keys()).toEqual([...STAYS].sort());
    expect(saved.session.keys()).toEqual([...TAB_STAYS].sort());
  });

  test("goes when it's somebody else, whose name replaces theirs", () => {
    forgetLastPerson("omar");
    expect(saved.local.keys()).toEqual([...STAYS, LAST_PERSON].sort());
    expect(saved.session.keys()).toEqual([...TAB_STAYS].sort());
    expect(saved.local.getItem(LAST_PERSON)).toBe("omar");
  });

  test("is all there for the same person", () => {
    forgetLastPerson("dana");
    expect(saved.local.keys()).toEqual([...GOES, ...STAYS, LAST_PERSON].sort());
    expect(saved.session.keys()).toEqual([...TAB_GOES, ...TAB_STAYS].sort());
  });
});

test("PostHog forgets them first, so nothing it still knows is saved again", () => {
  let knows: string | null = "dana@acme.test";
  reset = () => {
    knows = null;
    saved.local.setItem(PH_KEY, "a new visitor");
  };
  saved.local.setItem(LAST_PERSON, "dana");
  saved.local.setItem(PH_KEY, knows);
  forgetLastPerson(null);
  expect(knows).toBeNull();
  expect(saved.local.keys()).toEqual([]);
});

test("what a visitor saved stays, also once they sign in", () => {
  saved.local.setItem("model-favorites", "[]");
  for (const key of TAB_GOES) saved.session.setItem(key, "1");
  forgetLastPerson(null);
  forgetLastPerson("omar");
  expect(saved.local.keys()).toEqual(["model-favorites", LAST_PERSON]);
  expect(saved.session.keys()).toEqual([...TAB_GOES].sort());
});
