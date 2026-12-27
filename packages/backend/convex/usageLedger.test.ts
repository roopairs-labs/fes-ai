/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { internal } from "./_generated/api";
import { AI_COST_FEATURE_ID } from "./inference/billing";
import schema from "./schema";
import { chargeUsage, recordCharge, sendCharge } from "./usageLedger";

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
let autumn: "answers" | "is down" | "never answers" = "answers";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.stubEnv("AUTUMN_SECRET_KEY", "test-placeholder");
  sent = [];
  autumn = "answers";
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const { host, pathname } = new URL(request.url);
    if (host !== "api.useautumn.com") throw new Error(`no answer for ${host}`);
    if (pathname !== "/v1/track") return Response.json({ id: "bob", features: { usage: { balance: 5 } } });
    sent.push(((await request.json()) as { idempotency_key: string }).idempotency_key);
    if (autumn === "never answers") return await new Promise<never>(() => {});
    return autumn === "answers"
      ? Response.json({ id: "event", code: "event_received" })
      : Response.json({ message: "unavailable", code: "unavailable" }, { status: 503 });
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

/** The sweeper's run, this many seconds from now. */
async function sweepIn(t: T, seconds: number) {
  vi.setSystemTime(Date.now() + seconds * 1000);
  await t.action(internal.usageLedger.sweepPendingCharges, {});
}

describe("a charge", () => {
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
        createdAt: now,
        updatedAt: now,
      });
    });
    const charge = { ...CHARGE, assistantId, messageCost: 0.02 };
    expect(await t.action((ctx) => recordCharge(ctx, charge))).toBeNull();
    await sweepIn(t, 60);
    expect((await t.run((ctx) => ctx.db.get(assistantId)))?.usageCost).toBe(0.02);
    expect(await ledger(t)).toMatchObject([{ status: "settled", amount: 0 }]);
    expect(sent).toEqual([]);
  });
});
