/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");
const alice = {
  subject: "alice",
  issuer: "https://test.fes.ai",
  tokenIdentifier: "https://test.fes.ai|alice",
};
// Fake, split so the secret scan doesn't read it as a real key.
const DEPLOYMENT_KEY = "sk-or-" + "test-deployment";

const DAY_1 = Date.UTC(2026, 11, 23, 12, 0, 0);
const DAY_1_LAST_MS = Date.UTC(2026, 11, 23, 23, 59, 59, 999);
const DAY_2 = Date.UTC(2026, 11, 24, 0, 0, 0);

function claim(
  t: ReturnType<typeof convexTest>,
  userId: string,
  now: number,
  limits = { dailyLimit: 3, globalDailyLimit: 100 },
) {
  return t.mutation(internal.freeTier.usage.claimFreeMessage, {
    userId,
    now,
    ...limits,
  });
}

beforeEach(() => {
  vi.stubEnv("OPENROUTER_API_KEY", DEPLOYMENT_KEY);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("claimFreeMessage", () => {
  test("counts per user up to the daily cap, then refuses", async () => {
    const t = convexTest(schema, modules);
    expect(await claim(t, "alice", DAY_1)).toEqual({ ok: true, used: 1 });
    expect(await claim(t, "alice", DAY_1)).toEqual({ ok: true, used: 2 });
    expect(await claim(t, "alice", DAY_1)).toEqual({ ok: true, used: 3 });
    expect(await claim(t, "alice", DAY_1)).toEqual({
      ok: false,
      reason: "user",
    });
    // A refused claim never counts.
    expect(await claim(t, "alice", DAY_1)).toEqual({
      ok: false,
      reason: "user",
    });
  });

  test("each user has their own count", async () => {
    const t = convexTest(schema, modules);
    for (let i = 0; i < 3; i++) await claim(t, "alice", DAY_1);
    expect(await claim(t, "alice", DAY_1)).toMatchObject({ ok: false });
    expect(await claim(t, "bob", DAY_1)).toEqual({ ok: true, used: 1 });
  });

  test("the count rolls over at 00:00 UTC", async () => {
    const t = convexTest(schema, modules);
    for (let i = 0; i < 3; i++) await claim(t, "alice", DAY_1);
    expect(await claim(t, "alice", DAY_1_LAST_MS)).toMatchObject({
      ok: false,
      reason: "user",
    });
    expect(await claim(t, "alice", DAY_2)).toEqual({ ok: true, used: 1 });
  });

  test("the global cap stops everyone once the day's pool is spent", async () => {
    const t = convexTest(schema, modules);
    const limits = { dailyLimit: 30, globalDailyLimit: 2 };
    expect(await claim(t, "alice", DAY_1, limits)).toMatchObject({ ok: true });
    expect(await claim(t, "bob", DAY_1, limits)).toMatchObject({ ok: true });
    expect(await claim(t, "carol", DAY_1, limits)).toEqual({
      ok: false,
      reason: "global",
    });
    // A refused global claim doesn't eat into carol's own count either.
    expect(await claim(t, "carol", DAY_2, limits)).toEqual({
      ok: true,
      used: 1,
    });
  });

  test("a zero limit closes the free tier outright", async () => {
    const t = convexTest(schema, modules);
    expect(
      await claim(t, "alice", DAY_1, { dailyLimit: 0, globalDailyLimit: 100 }),
    ).toEqual({ ok: false, reason: "user" });
  });
});

describe("a workspace shares its free messages", () => {
  /* Every active member adds a day's worth, and anyone can use any of it.
     The tests give each person 3 a day. */
  const setup = () => convexTest(schema, modules);
  type T = ReturnType<typeof setup>;

  const workspace = (t: T, ...members: string[]) =>
    t.run(async (ctx) => {
      const workspaceId = await ctx.db.insert("workspaces", {
        name: "Acme HVAC",
        ownerUserId: members[0]!,
        createdAt: DAY_1,
      });
      for (const userId of members) await seat(ctx, workspaceId, userId);
      return workspaceId;
    });

  const seat = (ctx: MutationCtx, workspaceId: Id<"workspaces">, userId: string) =>
    ctx.db.insert("memberships", {
      workspaceId,
      userId,
      email: `${userId}@acme.test`,
      role: "member",
      status: "active",
      createdAt: DAY_1,
      updatedAt: DAY_1,
    });

  const join = (t: T, workspaceId: Id<"workspaces">, userId: string) =>
    t.run((ctx) => seat(ctx, workspaceId, userId));

  const leave = (t: T, userId: string) =>
    t.run(async (ctx) => {
      const seats = await ctx.db
        .query("memberships")
        .withIndex("by_user_status", (q) => q.eq("userId", userId).eq("status", "active"))
        .collect();
      for (const row of seats) await ctx.db.patch(row._id, { status: "removed" });
    });

  async function use(t: T, userId: string, messages: number) {
    for (let i = 0; i < messages; i++) {
      expect(await claim(t, userId, DAY_1)).toMatchObject({ ok: true });
    }
  }

  const refused = { ok: false, reason: "workspace" };

  test("one person can use all of it, and then it is gone for everyone in it", async () => {
    const t = setup();
    await workspace(t, "alice", "bob", "carol");
    await use(t, "alice", 9);
    for (const userId of ["alice", "bob", "carol"]) {
      expect(await claim(t, userId, DAY_1)).toEqual(refused);
    }
    expect(await claim(t, "bob", DAY_2)).toMatchObject({ ok: true });
  });

  test("other workspaces and people without one are untouched", async () => {
    const t = setup();
    await workspace(t, "alice", "bob");
    await workspace(t, "dave");
    await use(t, "alice", 6);
    await use(t, "dave", 3);
    await use(t, "erin", 3);
    // On your own, it is your own messages that ran out.
    expect(await claim(t, "dave", DAY_1)).toEqual({ ok: false, reason: "user" });
    expect(await claim(t, "erin", DAY_1)).toEqual({ ok: false, reason: "user" });
  });

  test("someone joining adds their messages, less what they used today", async () => {
    const t = setup();
    const acme = await workspace(t, "alice");
    await use(t, "alice", 3);
    await use(t, "bob", 1);
    await join(t, acme, "bob");
    await use(t, "alice", 2);
    expect(await claim(t, "bob", DAY_1)).toEqual(refused);
  });

  test("what a team used stays used when someone leaves", async () => {
    const t = setup();
    await workspace(t, "alice", "bob", "carol");
    await use(t, "bob", 9);
    await leave(t, "bob");
    expect(await claim(t, "alice", DAY_1)).toEqual(refused);
    expect(await claim(t, "carol", DAY_1)).toEqual(refused);
    expect(await claim(t, "bob", DAY_1)).toEqual({ ok: false, reason: "user" });
  });

  test("someone leaving takes along what is left of the messages they brought", async () => {
    const t = setup();
    await workspace(t, "alice", "bob", "carol");
    // Alice's own three first, then one of Bob's and one of Carol's.
    await use(t, "alice", 5);
    await leave(t, "bob");
    await use(t, "bob", 2);
    expect(await claim(t, "bob", DAY_1)).toEqual({ ok: false, reason: "user" });
    await use(t, "carol", 2);
    expect(await claim(t, "alice", DAY_1)).toEqual(refused);
  });

  test("a team that breaks up one by one has no more messages than before", async () => {
    const t = setup();
    const people = ["alice", "bob", "carol", "dave"];
    await workspace(t, ...people);
    let used = 0;
    const useAllOf = async (userId: string) => {
      while ((await claim(t, userId, DAY_1)).ok) used += 1;
    };
    for (const userId of people) {
      await useAllOf(userId);
      await leave(t, userId);
      await workspace(t, userId);
      await useAllOf(userId);
    }
    expect(used).toBe(3 * people.length);
  });

  test("a new workspace doesn't refill the day", async () => {
    const t = setup();
    await workspace(t, "alice", "bob");
    await use(t, "alice", 6);
    await leave(t, "alice");
    await workspace(t, "alice");
    expect(await claim(t, "alice", DAY_1)).toEqual({ ok: false, reason: "user" });
  });

  test("a failed reply gives its message back to all of them", async () => {
    const t = setup();
    vi.stubEnv("FES_FREE_DAILY_LIMIT", "3");
    await workspace(t, "alice", "bob");
    await use(t, "alice", 5);
    await t.mutation(internal.freeTier.usage.claimFreeMessage, {
      userId: "alice",
      streamId: "failed",
      now: DAY_1,
      dailyLimit: 3,
      globalDailyLimit: 100,
    });
    expect(await claim(t, "bob", DAY_1)).toEqual(refused);
    await t.mutation(internal.freeTier.usage.returnForStream, { streamId: "failed" });
    expect(await claim(t, "bob", DAY_1)).toMatchObject({ ok: true });
  });

  test("everyone in it reads the same count", async () => {
    const t = setup();
    vi.stubEnv("FES_FREE_DAILY_LIMIT", "3");
    await workspace(t, "alice", "bob", "carol");
    await use(t, "bob", 4);
    await use(t, "carol", 1);
    for (const subject of ["alice", "bob", "carol"]) {
      expect(
        await t
          .withIdentity({ ...alice, subject, tokenIdentifier: `${alice.issuer}|${subject}` })
          .query(api.freeTier.usage.status, { day: "2026-12-23" }),
      ).toMatchObject({ members: 3, dailyLimit: 9, used: 5, remaining: 4 });
    }
  });

  test("never reads as less than none left", async () => {
    const t = setup();
    await workspace(t, "alice", "bob");
    await use(t, "alice", 5);
    // The operator lowers the limit during the day.
    vi.stubEnv("FES_FREE_DAILY_LIMIT", "2");
    expect(
      await t.withIdentity(alice).query(api.freeTier.usage.status, { day: "2026-12-23" }),
    ).toMatchObject({ members: 2, dailyLimit: 4, used: 5, remaining: 0 });
  });
});

describe("pruneFreeUsage", () => {
  test("drops counters older than a week and keeps recent ones", async () => {
    const t = convexTest(schema, modules);
    const longAgo = DAY_1 - 10 * 24 * 60 * 60 * 1000;
    await claim(t, "alice", longAgo);
    await claim(t, "alice", DAY_1);
    await t.mutation(internal.freeTier.usage.pruneFreeUsage, { now: DAY_1 });
    const rows = await t.run((ctx) => ctx.db.query("freeUsageDaily").collect());
    expect(rows.map((row) => row.day).sort()).toEqual([
      "2026-12-23",
      "2026-12-23",
    ]);
  });

  test("the record of which reply took a message goes with them", async () => {
    const t = convexTest(schema, modules);
    const longAgo = DAY_1 - 10 * 24 * 60 * 60 * 1000;
    for (const [streamId, now] of [["old", longAgo], ["new", DAY_1]] as const) {
      await t.mutation(internal.freeTier.usage.claimFreeMessage, {
        userId: "alice",
        streamId,
        now,
        dailyLimit: 3,
        globalDailyLimit: 100,
      });
    }
    await t.mutation(internal.freeTier.usage.pruneFreeUsage, { now: DAY_1 });
    const claims = await t.run((ctx) => ctx.db.query("freeMessageClaims").collect());
    expect(claims.map((row) => row.streamId)).toEqual(["new"]);
  });

  test("a busy day's records all go, however many there are", async () => {
    vi.useFakeTimers();
    const t = convexTest(schema, modules);
    await t.run(async (ctx) => {
      for (let i = 0; i < 600; i++) {
        await ctx.db.insert("freeMessageClaims", { streamId: `old-${i}`, userId: "alice", day: "2026-12-13" });
      }
    });
    await t.mutation(internal.freeTier.usage.pruneFreeUsage, { now: DAY_1 });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await t.run((ctx) => ctx.db.query("freeMessageClaims").collect())).toEqual([]);
  });
});

describe("returnForStream", () => {
  test("gives a message back once, to the day it was taken", async () => {
    const t = convexTest(schema, modules);
    await claim(t, "alice", DAY_1);
    await t.mutation(internal.freeTier.usage.claimFreeMessage, {
      userId: "alice",
      streamId: "failed-after-midnight",
      now: DAY_1_LAST_MS,
      dailyLimit: 3,
      globalDailyLimit: 100,
    });
    await claim(t, "alice", DAY_2);
    for (let i = 0; i < 2; i++) {
      await t.mutation(internal.freeTier.usage.returnForStream, { streamId: "failed-after-midnight" });
    }
    const rows = await t.run((ctx) => ctx.db.query("freeUsageDaily").collect());
    expect(rows.filter((row) => row.counter === "user:alice").map((row) => [row.day, row.count])).toEqual([
      ["2026-12-23", 1],
      ["2026-12-24", 1],
    ]);
  });
});

describe("status", () => {
  test("signed out sees nothing", async () => {
    const t = convexTest(schema, modules);
    expect(await t.query(api.freeTier.usage.status, { day: "2026-12-23" }))
      .toBeNull();
  });

  test("a user on the shared key sees the free model and what's left", async () => {
    const t = convexTest(schema, modules);
    vi.stubEnv("FES_FREE_DAILY_LIMIT", "3");
    await claim(t, "alice", DAY_1);
    const status = await t
      .withIdentity(alice)
      .query(api.freeTier.usage.status, { day: "2026-12-23" });
    expect(status).toEqual({
      active: true,
      modelKey: "Fast",
      slug: "openai/gpt-5.4-nano",
      members: 1,
      dailyLimit: 3,
      used: 1,
      remaining: 2,
    });
  });

  test("a valid own key turns the free tier off", async () => {
    const t = convexTest(schema, modules);
    await t.run((ctx) =>
      ctx.db.insert("userModelKeys", {
        userId: "alice",
        provider: "openrouter",
        keyCipher: "cipher",
        last4: "0001",
        status: "valid",
        createdAt: DAY_1,
      }),
    );
    expect(
      await t
        .withIdentity(alice)
        .query(api.freeTier.usage.status, { day: "2026-12-23" }),
    ).toEqual({ active: false });
  });

  test("no deployment key means no free tier to show", async () => {
    const t = convexTest(schema, modules);
    vi.stubEnv("OPENROUTER_API_KEY", "");
    expect(
      await t
        .withIdentity(alice)
        .query(api.freeTier.usage.status, { day: "2026-12-23" }),
    ).toEqual({ active: false });
  });

  test("FES_FREE_MODEL picks another chat tier", async () => {
    const t = convexTest(schema, modules);
    vi.stubEnv("FES_FREE_MODEL", "Basic");
    const status = await t
      .withIdentity(alice)
      .query(api.freeTier.usage.status, { day: "2026-12-23" });
    expect(status).toMatchObject({
      active: true,
      modelKey: "Basic",
      slug: "moonshotai/kimi-k2.6",
    });
  });
});

describe("features:get, the daily count the pricing pages print", () => {
  /* Read signed out: those pages are public. It has to be the number
     freeTier/policy.ts enforces. */
  async function freeMessagesPerDay() {
    const t = convexTest(schema, modules);
    return (await t.query(api.features.get, {})).freeMessagesPerDay;
  }

  test("follows FES_FREE_DAILY_LIMIT", async () => {
    expect(await freeMessagesPerDay()).toBe(30);
    vi.stubEnv("FES_FREE_DAILY_LIMIT", "12");
    expect(await freeMessagesPerDay()).toBe(12);
  });

  test("a closed free tier promises nothing", async () => {
    vi.stubEnv("FES_FREE_DAILY_LIMIT", "0");
    expect(await freeMessagesPerDay()).toBeNull();
  });

  test("no deployment key promises nothing", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", "");
    expect(await freeMessagesPerDay()).toBeNull();
  });
});

describe("claimFreeMessage access re-check", () => {
  async function seat(t: ReturnType<typeof convexTest>, userId: string) {
    return await t.run(async (ctx) => {
      const now = Date.now();
      const workspaceId = await ctx.db.insert("workspaces", {
        name: "Acme HVAC",
        ownerUserId: userId,
        createdAt: now,
        kind: "company",
      });
      return await ctx.db.insert("memberships", {
        workspaceId,
        userId,
        email: `${userId}@acme.test`,
        role: "owner",
        status: "active",
        createdAt: now,
        updatedAt: now,
      });
    });
  }
  const counters = (t: ReturnType<typeof convexTest>) =>
    t.run((ctx) => ctx.db.query("freeUsageDaily").collect());

  beforeEach(() => {
    vi.stubEnv("FES_ACCESS_MODE", "invite_only");
    vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", "");
  });

  test("a seated member's claim counts", async () => {
    const t = convexTest(schema, modules);
    await seat(t, "alice");
    expect(await claim(t, "alice", DAY_1)).toEqual({ ok: true, used: 1 });
  });

  test("access ended before preflight: refused, and nothing is counted", async () => {
    const t = convexTest(schema, modules);
    const seatId = await seat(t, "alice");
    expect(await claim(t, "alice", DAY_1)).toEqual({ ok: true, used: 1 });
    const before = await counters(t);
    await t.run((ctx) => ctx.db.patch(seatId, { status: "removed", updatedAt: Date.now() }));
    expect(await claim(t, "alice", DAY_1)).toEqual({ ok: false, reason: "access" });
    // Neither the user's nor the global counter moved.
    expect(await counters(t)).toEqual(before);
  });

  test("never seated: refused with no counter rows at all", async () => {
    const t = convexTest(schema, modules);
    expect(await claim(t, "mallory", DAY_1)).toEqual({ ok: false, reason: "access" });
    expect(await counters(t)).toEqual([]);
  });
});
