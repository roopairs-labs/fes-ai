// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterEach, describe, expect, test } from "bun:test";

import {
  activeFreeTier,
  freeCapCopy,
  freeMessagesLeftLabel,
  freeResetAt,
  modelLabelFromSlug,
  resetTimeLabel,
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
    "27 of 30 free messages left.",
  );
  expect(freeMessagesLeftLabel({ remaining: 0, dailyLimit: 30 })).toBe(
    "No free messages left.",
  );
});

test("utcDay rolls over at 00:00 UTC", () => {
  const lastMs = Date.UTC(2026, 11, 23, 23, 59, 59, 999);
  expect(utcDay(lastMs)).toBe("2026-12-23");
  expect(utcDay(lastMs + 1)).toBe("2026-12-24");
});

describe("freeResetAt", () => {
  const midnight = Date.UTC(2026, 11, 28);

  test("is the next 00:00 UTC", () => {
    expect(freeResetAt(Date.UTC(2026, 11, 27, 18, 30))).toBe(midnight);
    expect(freeResetAt(midnight - 1)).toBe(midnight);
  });

  test("at 00:00 UTC the new day has started, so its own reset is next", () => {
    expect(freeResetAt(midnight)).toBe(Date.UTC(2026, 11, 29));
  });
});

describe("resetTimeLabel, on the reader's own clock", () => {
  /* `bun test` runs in UTC unless TZ says otherwise. */
  const testZone = process.env.TZ ?? "UTC";
  afterEach(() => {
    process.env.TZ = testZone;
  });
  /* Some ICU builds put a narrow no-break space before AM and PM. */
  const labelIn = (timeZone: string, now: number) => {
    process.env.TZ = timeZone;
    return resetTimeLabel(freeResetAt(now), now).replace(/\s/g, " ");
  };

  test("later the same day", () => {
    const winterMorning = Date.UTC(2026, 11, 27, 18);
    expect(labelIn("America/Los_Angeles", winterMorning)).toBe("at 4:00 PM");
    expect(labelIn("America/New_York", winterMorning)).toBe("at 7:00 PM");
  });

  test("follows daylight saving time", () => {
    const summerMorning = Date.UTC(2026, 6, 15, 18);
    expect(labelIn("America/Los_Angeles", summerMorning)).toBe("at 5:00 PM");
  });

  test("says tomorrow once today's reset has gone by", () => {
    const newYorkEvening = Date.UTC(2026, 11, 28, 1);
    expect(labelIn("America/New_York", newYorkEvening)).toBe(
      "tomorrow at 7:00 PM",
    );
  });

  test("drops tomorrow after the reader's own midnight", () => {
    const newYorkNextMorning = Date.UTC(2026, 11, 28, 14);
    expect(labelIn("America/New_York", newYorkNextMorning)).toBe("at 7:00 PM");
  });

  test("a reset at local midnight says midnight, not tomorrow", () => {
    expect(labelIn("Europe/London", Date.UTC(2026, 11, 27, 18))).toBe(
      "at midnight",
    );
  });

  test("zones off the hour", () => {
    expect(labelIn("Asia/Kolkata", Date.UTC(2026, 11, 27, 10))).toBe(
      "tomorrow at 5:30 AM",
    );
  });
});

describe("freeCapCopy", () => {
  test("names the reset for either cap, and never says just tomorrow", () => {
    expect(freeCapCopy("user", "at 4:00 PM")).toEqual({
      headline: "You're out of free messages for now.",
      subline:
        "Come back at 4:00 PM for a fresh batch, or add your own OpenRouter key in Settings > Models to keep going now.",
    });
    expect(freeCapCopy("global", "tomorrow at 7:00 PM")).toEqual({
      headline: "The free tier is all tapped out for now.",
      subline:
        "Come back tomorrow at 7:00 PM, or add your own OpenRouter key in Settings > Models to keep going now.",
    });
  });

  test("once the count has reset, it offers the reply again", () => {
    expect(freeCapCopy("user", null)).toEqual({
      headline: "Your free messages have reset.",
      subline: "Try again to get this reply.",
    });
    expect(freeCapCopy("global", null)).toEqual({
      headline: "The free tier has reset.",
      subline: "Try again to get this reply.",
    });
  });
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
