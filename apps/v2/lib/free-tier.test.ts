// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";

import {
  activeFreeTier,
  freeMessagesLeftLabel,
  modelLabelFromSlug,
  utcDay,
} from "./free-tier";
import { parseMessageError } from "./messages";

const ACTIVE = {
  active: true as const,
  modelKey: "Fast" as const,
  slug: "openai/gpt-5.4-nano",
  dailyLimit: 30,
  used: 3,
  remaining: 27,
};

describe("activeFreeTier", () => {
  test("own key (inactive) or signed out shows no free tier", () => {
    expect(
      activeFreeTier({ status: { active: false }, billing: false, isPaid: true }),
    ).toBeNull();
    expect(
      activeFreeTier({ status: null, billing: false, isPaid: true }),
    ).toBeNull();
    expect(
      activeFreeTier({ status: undefined, billing: false, isPaid: true }),
    ).toBeNull();
  });

  test("billing off: the shared key alone means free tier", () => {
    expect(
      activeFreeTier({ status: ACTIVE, billing: false, isPaid: true }),
    ).toEqual(ACTIVE);
  });

  test("billing on: a paid plan on the shared key isn't capped", () => {
    expect(
      activeFreeTier({ status: ACTIVE, billing: true, isPaid: true }),
    ).toBeNull();
    expect(
      activeFreeTier({ status: ACTIVE, billing: true, isPaid: false }),
    ).toEqual(ACTIVE);
  });
});

test("modelLabelFromSlug", () => {
  expect(modelLabelFromSlug("openai/gpt-5.4-nano")).toBe("gpt-5.4-nano");
  expect(modelLabelFromSlug("plain")).toBe("plain");
});

test("freeMessagesLeftLabel", () => {
  expect(freeMessagesLeftLabel({ remaining: 27, dailyLimit: 30 })).toBe(
    "27 of 30 free messages left today.",
  );
  expect(freeMessagesLeftLabel({ remaining: 0, dailyLimit: 30 })).toBe(
    "No free messages left today.",
  );
});

test("utcDay rolls over at 00:00 UTC", () => {
  const lastMs = Date.UTC(2026, 11, 23, 23, 59, 59, 999);
  expect(utcDay(lastMs)).toBe("2026-12-23");
  expect(utcDay(lastMs + 1)).toBe("2026-12-24");
});

describe("parseMessageError free cap", () => {
  test("reads both cap reasons", () => {
    expect(parseMessageError("__FREE_CAP__:user")).toEqual({
      kind: "free_cap",
      reason: "user",
    });
    expect(parseMessageError("__FREE_CAP__:global")).toEqual({
      kind: "free_cap",
      reason: "global",
    });
  });

  test("an unknown reason reads as the user's own cap", () => {
    expect(parseMessageError("__FREE_CAP__:what")).toEqual({
      kind: "free_cap",
      reason: "user",
    });
  });

  test("the add-a-key sentinel is untouched", () => {
    expect(parseMessageError("__MODEL_KEY__:no_key")).toEqual({
      kind: "model_key",
      problem: "no_key",
    });
  });
});
