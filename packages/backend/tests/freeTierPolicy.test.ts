import { describe, expect, test } from "bun:test";

import { MODEL_IDS } from "../convex/inference/billing";
import {
  chatTurnModel,
  DEFAULT_FREE_DAILY_LIMIT,
  DEFAULT_FREE_GLOBAL_DAILY_LIMIT,
  decideFreeCap,
  freeCapSentinel,
  isFreeTierTurn,
  nextShare,
  parseFreeModel,
  readFreeTierConfig,
  utcDay,
} from "../convex/freeTier/policy";

describe("readFreeTierConfig", () => {
  test("defaults: the Fast tier, 30 per user, 2000 overall", () => {
    expect(readFreeTierConfig({})).toEqual({
      modelKey: "Fast",
      dailyLimit: 30,
      globalDailyLimit: 2000,
    });
    expect(DEFAULT_FREE_DAILY_LIMIT).toBe(30);
    expect(DEFAULT_FREE_GLOBAL_DAILY_LIMIT).toBe(2000);
  });

  test("reads both limits from the env", () => {
    expect(
      readFreeTierConfig({
        FES_FREE_DAILY_LIMIT: "5",
        FES_FREE_GLOBAL_DAILY_LIMIT: " 120 ",
      }),
    ).toMatchObject({ dailyLimit: 5, globalDailyLimit: 120 });
  });

  test("zero is a real limit: the free tier is closed", () => {
    expect(
      readFreeTierConfig({ FES_FREE_DAILY_LIMIT: "0" }).dailyLimit,
    ).toBe(0);
  });

  test("junk limits fall back to the defaults", () => {
    for (const raw of ["", "abc", "-3", "2.5", "1e3"]) {
      expect(
        readFreeTierConfig({
          FES_FREE_DAILY_LIMIT: raw,
          FES_FREE_GLOBAL_DAILY_LIMIT: raw,
        }),
      ).toMatchObject({ dailyLimit: 30, globalDailyLimit: 2000 });
    }
  });
});

describe("parseFreeModel (model forcing)", () => {
  test("unset means the Fast tier (gpt-5.4-nano)", () => {
    expect(parseFreeModel(undefined)).toBe("Fast");
    expect(MODEL_IDS[parseFreeModel(undefined)]).toBe("openai/gpt-5.4-nano");
  });

  test("takes a chat tier by key, any case", () => {
    expect(parseFreeModel("Basic")).toBe("Basic");
    expect(parseFreeModel("max")).toBe("Max");
    expect(parseFreeModel(" fast ")).toBe("Fast");
  });

  test("takes a chat tier by its OpenRouter slug", () => {
    expect(parseFreeModel(MODEL_IDS.Basic)).toBe("Basic");
    expect(parseFreeModel(MODEL_IDS.Fast)).toBe("Fast");
  });

  test("refuses Auto, Image and unknown models", () => {
    for (const raw of [
      "Auto",
      MODEL_IDS.Auto,
      "Image",
      MODEL_IDS.Image,
      "anthropic/claude-opus-9",
      "nonsense",
    ]) {
      expect(parseFreeModel(raw)).toBe("Fast");
    }
  });
});

describe("chatTurnModel (model forcing)", () => {
  test("the free tier runs its model whatever the picker says", () => {
    for (const requestedModelKey of ["Auto", "Basic", "Max", "Image"] as const) {
      expect(
        chatTurnModel({
          freeTurn: true,
          freeModelKey: "Fast",
          requestedModelKey,
          wireModel: requestedModelKey,
          isPaid: true,
        }),
      ).toEqual({ modelKey: "Fast", wireModel: undefined });
    }
  });

  test("the free tier drops a catalog model slug", () => {
    expect(
      chatTurnModel({
        freeTurn: true,
        freeModelKey: "Fast",
        requestedModelKey: "Auto",
        wireModel: "anthropic/claude-opus-9",
        isPaid: true,
      }),
    ).toEqual({ modelKey: "Fast", wireModel: undefined });
  });

  test("billing off reads as paid, yet the free tier keeps Fast (not Basic)", () => {
    expect(
      chatTurnModel({
        freeTurn: true,
        freeModelKey: "Fast",
        requestedModelKey: "Fast",
        wireModel: "Fast",
        isPaid: true,
      }).modelKey,
    ).toBe("Fast");
  });

  test("own key keeps the pick and its catalog slug", () => {
    expect(
      chatTurnModel({
        freeTurn: false,
        freeModelKey: "Fast",
        requestedModelKey: "Max",
        wireModel: "Max",
        isPaid: true,
      }),
    ).toEqual({ modelKey: "Max", wireModel: "Max" });
    expect(
      chatTurnModel({
        freeTurn: false,
        freeModelKey: "Fast",
        requestedModelKey: "Auto",
        wireModel: "anthropic/claude-opus-9",
        isPaid: true,
      }),
    ).toEqual({ modelKey: "Auto", wireModel: "anthropic/claude-opus-9" });
  });
});

describe("isFreeTierTurn (own-key bypass)", () => {
  test("own key is never the free tier", () => {
    for (const billingOn of [true, false]) {
      for (const isPaid of [true, false]) {
        expect(
          isFreeTierTurn({ keySource: "user", billingOn, isPaid }),
        ).toBe(false);
      }
    }
  });

  test("shared key with billing off is the free tier", () => {
    // Billing off reads everyone as paid; the shared key still caps them.
    expect(
      isFreeTierTurn({ keySource: "deployment", billingOn: false, isPaid: true }),
    ).toBe(true);
  });

  test("shared key with billing on: free plans capped, paid plans not", () => {
    expect(
      isFreeTierTurn({ keySource: "deployment", billingOn: true, isPaid: false }),
    ).toBe(true);
    expect(
      isFreeTierTurn({ keySource: "deployment", billingOn: true, isPaid: true }),
    ).toBe(false);
  });
});

describe("decideFreeCap", () => {
  const limits = { dailyLimit: 3, globalDailyLimit: 10 };

  test("under both caps passes", () => {
    expect(decideFreeCap({ pool: { members: 1, used: 2 }, globalUsed: 9, ...limits })).toEqual({
      ok: true,
    });
  });

  test("the user's own cap names the user", () => {
    expect(decideFreeCap({ pool: { members: 1, used: 3 }, globalUsed: 0, ...limits })).toEqual({
      ok: false,
      reason: "user",
    });
  });

  test("a workspace shares what its members bring, and its cap names it", () => {
    const pool = { members: 4, used: 11 };
    expect(decideFreeCap({ pool, globalUsed: 0, ...limits })).toEqual({ ok: true });
    expect(
      decideFreeCap({ pool: { ...pool, used: 12 }, globalUsed: 0, ...limits }),
    ).toEqual({ ok: false, reason: "workspace" });
  });

  test("the global cap stops someone who still has messages left", () => {
    expect(decideFreeCap({ pool: { members: 1, used: 0 }, globalUsed: 10, ...limits })).toEqual({
      ok: false,
      reason: "global",
    });
  });

  test("both hit: the user's own cap wins, it says when it resets", () => {
    expect(decideFreeCap({ pool: { members: 1, used: 3 }, globalUsed: 10, ...limits })).toEqual({
      ok: false,
      reason: "user",
    });
  });
});

describe("nextShare", () => {
  const team = (alice: number, bob: number, carol: number) => [
    { userId: "alice", used: alice },
    { userId: "bob", used: bob },
    { userId: "carol", used: carol },
  ];

  test("the sender's own messages go first, even when a teammate has more left", () => {
    expect(nextShare("alice", team(2, 0, 0), 3)).toBe("alice");
  });

  test("then the teammate's with the most left", () => {
    expect(nextShare("alice", team(3, 2, 1), 3)).toBe("carol");
    expect(nextShare("carol", team(1, 2, 3), 3)).toBe("alice");
  });

  test("on your own, they are always yours", () => {
    expect(nextShare("alice", [{ userId: "alice", used: 0 }], 3)).toBe("alice");
  });
});

describe("utcDay", () => {
  test("rolls over at 00:00 UTC, not local midnight", () => {
    const lastSecond = Date.UTC(2026, 11, 23, 23, 59, 59, 999);
    expect(utcDay(lastSecond)).toBe("2026-12-23");
    expect(utcDay(lastSecond + 1)).toBe("2026-12-24");
  });
});

test("sentinel format", () => {
  expect(freeCapSentinel("user")).toBe("__FREE_CAP__:user");
  expect(freeCapSentinel("workspace")).toBe("__FREE_CAP__:workspace");
  expect(freeCapSentinel("global")).toBe("__FREE_CAP__:global");
});
