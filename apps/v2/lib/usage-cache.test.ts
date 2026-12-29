// @ts-expect-error Bun provides this module to its runner, not the app's tsconfig.
import { expect, test } from "bun:test";

import { readCachedUsage } from "./usage-cache";

test("only the verified actor and workspace can reuse usage from storage", () => {
  const usage = {
    planId: "mini",
    planName: "Mini",
    unlimited: false,
    remainingPct: 25,
    freeMessages: null,
    nextResetAt: null,
  };
  const stored = JSON.stringify({ scope: "olivia:acme", usage });

  expect(readCachedUsage(stored, "olivia:acme")).toEqual(usage);
  expect(readCachedUsage(stored, "olivia:beta")).toBeNull();
  expect(readCachedUsage(stored, "bill:acme")).toBeNull();
  expect(readCachedUsage(stored, null)).toBeNull();
  expect(readCachedUsage(JSON.stringify(usage), "olivia:acme")).toBeNull();
});
