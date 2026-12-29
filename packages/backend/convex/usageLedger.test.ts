/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { getFunctionName } from "convex/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { internal } from "./_generated/api";
import type { ActionCtx } from "./_generated/server";
import { AI_COST_FEATURE_ID } from "./inference/billing";
import schema from "./schema";
import { chargeUsage, FREE_MESSAGES_FEATURE_ID, recordCharge, sendCharge } from "./usageLedger";

/* The ledger between a paid answer and Autumn. A charge is written down before
   it is sent. The function that wrote it sends it, and the sweeper sends what
   that function could not, under the same key. */

const modules = import.meta.glob("/convex/**/*.ts");
const KEY = "reply-1:ai";
const CHARGE = {
  customerId: "bob",
  idempotencyKey: KEY,
  feature: AI_COST_FEATURE_ID,
  amount: 0.02,
  source: "locked_turn",
} as const;

/** The keys Autumn was sent, repeats included. */
let sent: string[] = [];
let autumn: "answers" | "is down" | "never answers" | "takes it, but the answer is lost" | "cannot confirm" = "answers";
/** What bob has left at Autumn, and the keys it took a charge for. */
let left = { usage: 5, extra_usage: 5, messages: 30 };
let unlimited = false;
let taken = new Set<string>();
/** What Autumn refuses for now: reads of what bob has left, or charges on extra usage. */
let refuses: "reads" | "extra_usage" | undefined;
/** Runs before Autumn says what bob has left. */
let beforeRead = async () => {};
let beforeTrack = async () => {};

const down = () => Response.json({ message: "unavailable", code: "unavailable" }, { status: 503 });

type Track = { feature_id: string; value: number; idempotency_key: string };

/** Autumn takes a charge once per key, and answers a repeat with a 409. */
async function track({ feature_id, value, idempotency_key: key }: Track): Promise<Response> {
  sent.push(key);
  await beforeTrack();
  if (autumn === "is down" || refuses === feature_id) return down();
  if (autumn === "cannot confirm") return Response.json({ code: "event_received" }, { status: 202 });
  if (autumn === "never answers") return await new Promise<never>(() => {});
  const repeat = taken.has(key);
  if (!repeat) {
    taken.add(key);
    left[feature_id === AI_COST_FEATURE_ID ? "usage" : (feature_id as keyof typeof left)] -= value;
  }
  if (autumn === "takes it, but the answer is lost") return await new Promise<never>(() => {});
  return repeat
    ? Response.json({ message: "already used", code: "duplicate_idempotency_key" }, { status: 409 })
    : Response.json({ id: "event", code: "event_received" });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.stubEnv("AUTUMN_SECRET_KEY", "test-placeholder");
  sent = [];
  autumn = "answers";
  left = { usage: 5, extra_usage: 5, messages: 30 };
  unlimited = false;
  taken = new Set();
  refuses = undefined;
  beforeRead = async () => {};
  beforeTrack = async () => {};
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const { host, pathname } = new URL(request.url);
    if (host !== "api.useautumn.com") throw new Error(`no answer for ${host}`);
    if (pathname === "/v1/track") return await track((await request.json()) as Track);
    await beforeRead();
    if (refuses === "reads") return down();
    const { usage, extra_usage } = left;
    return Response.json({
      id: "bob",
      features: { usage: { balance: usage, unlimited }, extra_usage: { balance: extra_usage } },
    });
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const setup = () => convexTest(schema, modules);
type T = ReturnType<typeof setup>;

const ledger = (t: T) => t.run((ctx) => ctx.db.query("usageCharges").collect());

/** `ctx`, on a busy deployment: Convex gives up on this mutation the first time it runs. */
function timingOutOnce(ctx: ActionCtx, name: string): ActionCtx {
  let timedOut = false;
  const runMutation: ActionCtx["runMutation"] = async (mutation, ...args) => {
    if (timedOut || getFunctionName(mutation) !== name) return await ctx.runMutation(mutation, ...args);
    timedOut = true;
    throw new Error("Function execution timed out (maximum duration: 1s)");
  };
  return { ...ctx, runMutation };
}

/** The sweeper's run, this many seconds from now. */
async function sweepIn(t: T, seconds: number) {
  vi.setSystemTime(Date.now() + seconds * 1000);
  await t.action(internal.usageLedger.sweepPendingCharges, {});
}

describe("a charge", () => {
  test("only deducts the amount available across both balances", async () => {
    const t = setup();
    left.usage = 0.002;
    left.extra_usage = 0.005;
    const extra = await t.action((ctx) => chargeUsage(ctx, CHARGE));
    expect(extra).toBe(0.005);
    expect(left.usage).toBeCloseTo(0, 9);
    expect(left.extra_usage).toBeCloseTo(0, 9);
    expect(await ledger(t)).toMatchObject([{
      amount: CHARGE.amount, includedPortion: 0.002, extraPortion: 0.005, status: "settled",
    }]);
  });

  test("only settles after Autumn confirms the deduction", async () => {
    const t = setup();
    autumn = "cannot confirm";
    await t.action((ctx) => chargeUsage(ctx, CHARGE));
    expect(await ledger(t)).toMatchObject([{ status: "pending" }]);
    expect(left.usage).toBe(5);
    autumn = "answers";
    await sweepIn(t, 60);
    expect(await ledger(t)).toMatchObject([{ status: "settled" }]);
    expect(sent).toEqual([`${KEY}:usage`, `${KEY}:usage`]);
  });

  test("overlapping charges settle the included and prepaid balances in order", async () => {
    left.usage = 0.03;
    let complete = () => {};
    beforeTrack = async () => {
      if (sent.length === 1) await new Promise<void>((resolve) => { complete = resolve; });
    };
    const t = setup();
    await t.action(async (ctx) => {
      const first = chargeUsage(ctx, CHARGE);
      await vi.waitFor(() => expect(sent).toHaveLength(1));
      try {
        await chargeUsage(ctx, { ...CHARGE, idempotencyKey: "reply-2:ai" });
      } finally {
        complete();
        await first;
      }
    });
    await sweepIn(t, 60);
    expect(left.usage).toBeCloseTo(0, 9);
    expect(left.extra_usage).toBeCloseTo(4.99, 9);
  });

  test("is on the books before it is sent", async () => {
    const t = setup();
    const charge = await t.action((ctx) => recordCharge(ctx, CHARGE));
    expect(await ledger(t)).toMatchObject([{ idempotencyKey: KEY, status: "pending", attempts: 0 }]);
    expect(sent).toEqual([]);

    await t.action((ctx) => sendCharge(ctx, charge!));
    expect(await ledger(t)).toMatchObject([{ status: "settled", attempts: 1 }]);
    expect(sent).toEqual([`${KEY}:usage`]);
  });

  test("is left alone by the sweeper while its own send can still be running", async () => {
    const t = setup();
    await t.action((ctx) => recordCharge(ctx, CHARGE));
    await sweepIn(t, 0);
    await sweepIn(t, 19);
    expect(sent).toEqual([]);

    await sweepIn(t, 1);
    expect(sent).toEqual([`${KEY}:usage`]);
    expect(await ledger(t)).toMatchObject([{ status: "settled" }]);
  });

  test("is sent again under the same key when its send was cut off", async () => {
    const t = setup();
    autumn = "never answers";
    await t.action(async (ctx) => {
      const charge = await recordCharge(ctx, CHARGE);
      void sendCharge(ctx, charge!);
      await vi.waitFor(() => expect(sent).toHaveLength(1));
    });

    autumn = "answers";
    await sweepIn(t, 60);
    await sweepIn(t, 60);
    expect(sent).toEqual([`${KEY}:usage`, `${KEY}:usage`]);
    expect(await ledger(t)).toMatchObject([{ status: "settled" }]);
  });

  test("waits out an outage and then settles once", async () => {
    const t = setup();
    autumn = "is down";
    await t.action((ctx) => chargeUsage(ctx, CHARGE));
    await sweepIn(t, 0);
    expect(await ledger(t)).toMatchObject([{ status: "pending", attempts: 1 }]);

    autumn = "answers";
    sent = [];
    await sweepIn(t, 60);
    await sweepIn(t, 60);
    expect(sent).toEqual([`${KEY}:usage`]);
    expect(await ledger(t)).toMatchObject([{ status: "settled", attempts: 2 }]);
  });

  test("that has settled is not opened again under its key", async () => {
    const t = setup();
    await t.action((ctx) => chargeUsage(ctx, CHARGE));
    await t.action((ctx) => chargeUsage(ctx, CHARGE));
    expect(sent).toEqual([`${KEY}:usage`]);
    expect(await ledger(t)).toHaveLength(1);
  });

  test("still gets on the books when writing it down times out once", async () => {
    const t = setup();
    await t.action((ctx) => chargeUsage(timingOutOnce(ctx, "usageLedger:openCharge"), CHARGE));
    expect(await ledger(t)).toMatchObject([{ status: "settled" }]);
    expect(sent).toEqual([`${KEY}:usage`]);
  });

  test("takes nothing from extra usage on an unlimited plan", async () => {
    left.usage = 0;
    unlimited = true;
    const t = setup();
    await t.action((ctx) => chargeUsage(ctx, CHARGE));
    expect(sent).toEqual([`${KEY}:usage`]);
    expect(await ledger(t)).toMatchObject([{ status: "settled" }]);
  });

  test("only puts the cost on the reply when billing is off", async () => {
    vi.stubEnv("AUTUMN_SECRET_KEY", "");
    const t = setup();
    const assistantId = await t.run(async (ctx) => {
      const now = Date.now();
      const threadId = await ctx.db.insert("threads", {
        userId: "bob",
        title: "Walk-in cooler",
        titleStatus: "ready",
        createdAt: now,
        updatedAt: now,
      });
      return await ctx.db.insert("messages", {
        threadId,
        userId: "bob",
        role: "assistant",
        content: "",
        lockedAttemptId: "reply-attempt",
        createdAt: now,
        updatedAt: now,
      });
    });
    const charge = { ...CHARGE, assistantId, assistantAttempt: { kind: "locked", id: "reply-attempt" } as const, messageCost: 0.02 };
    expect(await t.action((ctx) => recordCharge(ctx, charge))).toBeNull();
    await sweepIn(t, 60);
    expect((await t.run((ctx) => ctx.db.get(assistantId)))?.usageCost).toBe(0.02);
    expect(await ledger(t)).toMatchObject([{ status: "settled", amount: 0 }]);
    expect(sent).toEqual([]);
  });
});

describe("a charge that is sent again", () => {
  /** Autumn takes the first send, but bob's charge never hears about it. */
  async function loseTheAnswer(t: T, charge: Parameters<typeof chargeUsage>[1] = CHARGE) {
    autumn = "takes it, but the answer is lost";
    await t.action(async (ctx) => {
      void chargeUsage(ctx, charge);
      await vi.waitFor(() => expect(sent).toHaveLength(1));
    });
    autumn = "answers";
  }

  test.each([
    { plan: 0, fromPlan: 0 },
    { plan: 0.01, fromPlan: 0.01 },
    { plan: 0.02, fromPlan: 0.02 },
    { plan: 0.03, fromPlan: 0.02 },
    { plan: 5, fromPlan: 0.02 },
  ])("takes its amount once when the first answer is lost, with $plan left on the plan", async ({ plan, fromPlan }) => {
    left.usage = plan;
    const t = setup();
    await loseTheAnswer(t);
    await sweepIn(t, 60);
    expect(await ledger(t)).toMatchObject([{ status: "settled", attempts: 1 }]);
    expect(plan - left.usage).toBeCloseTo(fromPlan, 9);
    expect(5 - left.extra_usage).toBeCloseTo(CHARGE.amount - fromPlan, 9);
  });

  test("takes only the rest from extra usage when the plan's part had gone through", async () => {
    left.usage = 0.01;
    refuses = "extra_usage";
    const t = setup();
    await t.action((ctx) => chargeUsage(ctx, CHARGE));
    expect(await ledger(t)).toMatchObject([{ status: "pending" }]);

    refuses = undefined;
    await sweepIn(t, 60);
    expect(await ledger(t)).toMatchObject([{ status: "settled" }]);
    expect(left.usage).toBeCloseTo(0, 9);
    expect(left.extra_usage).toBeCloseTo(4.99, 9);
  });

  test("does not price another charge while a customer's split is only partly confirmed", async () => {
    left.usage = 0.01;
    refuses = "extra_usage";
    const t = setup();
    await t.action((ctx) => chargeUsage(ctx, CHARGE));
    await t.action((ctx) => chargeUsage(ctx, { ...CHARGE, idempotencyKey: "next-reply" }));
    expect(sent).toEqual([`${KEY}:usage`, `${KEY}:extra`]);

    refuses = undefined;
    await sweepIn(t, 60);
    await sweepIn(t, 60);
    expect(await ledger(t)).toMatchObject([
      { idempotencyKey: KEY, status: "settled" },
      { idempotencyKey: "next-reply", status: "settled" },
    ]);
    expect(left.usage).toBeCloseTo(0, 9);
    expect(left.extra_usage).toBeCloseTo(4.97, 9);
  });

  test.each([
    { plan: 0, fromPlan: 0 },
    { plan: 0.005, fromPlan: 0.005 },
    { plan: 5, fromPlan: 0.02 },
  ])("isn't sent until Autumn can say what is left, with $plan left on the plan", async ({ plan, fromPlan }) => {
    left.usage = plan;
    refuses = "reads";
    const t = setup();
    await t.action((ctx) => chargeUsage(ctx, CHARGE));
    expect(sent).toEqual([]);
    expect(await ledger(t)).toMatchObject([{ status: "pending", attempts: 1 }]);

    refuses = undefined;
    await sweepIn(t, 60);
    expect(await ledger(t)).toMatchObject([{ status: "settled", attempts: 2 }]);
    expect(plan - left.usage).toBeCloseTo(fromPlan, 9);
    expect(5 - left.extra_usage).toBeCloseTo(CHARGE.amount - fromPlan, 9);
  });

  test("isn't sent until its split is saved", async () => {
    left.usage = 0.01;
    const t = setup();
    await t.action((ctx) => chargeUsage(timingOutOnce(ctx, "usageLedger:saveExtraPortion"), CHARGE));
    expect(sent).toEqual([]);
    await sweepIn(t, 60);
    expect(await ledger(t)).toMatchObject([{ status: "settled" }]);
    expect(left.usage).toBeCloseTo(0, 9);
    expect(left.extra_usage).toBeCloseTo(4.99, 9);
  });

  test("asks for the same split when two sends of it overlap", async () => {
    left.usage = 0.02;
    let answerFirst = () => {};
    let reads = 0;
    beforeRead = async () => {
      reads += 1;
      if (reads === 1) await new Promise<void>((resolve) => (answerFirst = resolve));
    };
    const t = setup();
    await t.action(async (ctx) => {
      const first = chargeUsage(ctx, CHARGE);
      await vi.waitFor(() => expect(reads).toBe(1));
      await sweepIn(t, 60);
      expect(left).toMatchObject({ usage: 0, extra_usage: 5 });
      answerFirst();
      await first;
    });
    expect(await ledger(t)).toMatchObject([{ status: "settled" }]);
    expect(left).toMatchObject({ usage: 0, extra_usage: 5 });
  });

  test("counts as sent when Autumn took it but the row wasn't marked", async () => {
    const t = setup();
    await t.action((ctx) => chargeUsage(timingOutOnce(ctx, "usageLedger:markChargeSettled"), CHARGE));
    expect(await ledger(t)).toMatchObject([{ status: "pending" }]);
    await sweepIn(t, 60);
    expect(await ledger(t)).toMatchObject([{ status: "settled" }]);
    expect(5 - left.usage).toBeCloseTo(CHARGE.amount, 9);
  });

  test("counts a free message once", async () => {
    const t = setup();
    await loseTheAnswer(t, { ...CHARGE, feature: FREE_MESSAGES_FEATURE_ID, amount: 1 });
    await sweepIn(t, 60);
    expect(await ledger(t)).toMatchObject([{ status: "settled" }]);
    expect(left).toEqual({ usage: 5, extra_usage: 5, messages: 29 });
  });
});

describe("a charge that nobody could send for a day", () => {
  const HOUR = 60 * 60;

  /** Autumn takes the charge, bob never hears about it, and the key is gone until `hours` later. */
  async function takenThenNoKeyFor(t: T, hours: number) {
    autumn = "takes it, but the answer is lost";
    await t.action(async (ctx) => {
      void chargeUsage(ctx, CHARGE);
      await vi.waitFor(() => expect(sent).toHaveLength(1));
    });
    autumn = "answers";
    vi.stubEnv("AUTUMN_SECRET_KEY", "");
    await sweepIn(t, hours * HOUR);
    vi.stubEnv("AUTUMN_SECRET_KEY", "test-placeholder");
    if (hours >= 24) taken.clear();
  }

  test("is given up on, because Autumn no longer knows its key", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const t = setup();
    await takenThenNoKeyFor(t, 24);
    await sweepIn(t, 60);
    await sweepIn(t, 24 * HOUR);
    expect(sent).toHaveLength(1);
    expect(5 - left.usage).toBeCloseTo(CHARGE.amount, 9);
    expect(await ledger(t)).toMatchObject([{ status: "failed", lastError: expect.stringContaining("Too old to send") }]);
    expect(logged).toHaveBeenCalledWith("usage_charge_abandoned", expect.objectContaining({ amount: CHARGE.amount }));
    logged.mockRestore();
  });

  test("isn't sent by a caller that charges for it again either", async () => {
    const t = setup();
    await takenThenNoKeyFor(t, 24);
    await t.action((ctx) => chargeUsage(ctx, CHARGE));
    expect(sent).toHaveLength(1);
    expect(await ledger(t)).toHaveLength(1);
  });

  test("still goes out while Autumn knows its key", async () => {
    const t = setup();
    await takenThenNoKeyFor(t, 22);
    await sweepIn(t, 60);
    expect(sent).toEqual([`${KEY}:usage`, `${KEY}:usage`]);
    expect(await ledger(t)).toMatchObject([{ status: "settled" }]);
    expect(5 - left.usage).toBeCloseTo(CHARGE.amount, 9);
  });
});

describe("a backlog of charges", () => {
  test("is sent in runs that end before Convex's 30 minute limit, however slow Autumn is", async () => {
    const t = setup();
    await t.run(async (ctx) => {
      for (let i = 0; i < 120; i += 1) {
        await ctx.db.insert("usageCharges", {
          customerId: "bob",
          idempotencyKey: `reply-${i}:ai`,
          feature: AI_COST_FEATURE_ID,
          amount: 0.02,
          status: "pending",
          attempts: 1,
          nextAttemptAt: Date.now(),
          source: "assistant_turn",
          createdAt: Date.now(),
        });
      }
    });
    await sweepIn(t, 0);
    const secondsAtWorst = sent.length * 20;
    expect(secondsAtWorst).toBeLessThan(30 * 60);

    for (let run = 0; run < 5; run += 1) await sweepIn(t, 60);
    expect(new Set(sent).size).toBe(120);
    expect(sent).toHaveLength(120);
  });
});
