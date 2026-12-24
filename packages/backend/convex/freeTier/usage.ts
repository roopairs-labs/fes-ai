import { v } from "convex/values";

import { internal } from "../_generated/api";
import { internalMutation, type DatabaseReader } from "../_generated/server";
import { MODEL_IDS } from "../inference/billing";
import { readTierOverride } from "../models";
import {
  decideFreeCap,
  readFreeTierConfig,
  utcDay,
  type FreeModelKey,
} from "./policy";
import { isStillAllowed, query } from "../membership/guard";

/* The free tier's counters (rules in ./policy.ts). One mutation checks and
   bumps both the user's and the global count, so two tabs racing can't both
   take the last message: Convex reruns the loser against the new count. */

const GLOBAL_COUNTER = "global";
const KEEP_DAYS = 7;
const PRUNE_BATCH = 256;
const DAY_MS = 24 * 60 * 60 * 1000;

function userCounter(userId: string): string {
  return `user:${userId}`;
}

function readCounter(db: DatabaseReader, day: string, counter: string) {
  return db
    .query("freeUsageDaily")
    .withIndex("by_day_and_counter", (q) =>
      q.eq("day", day).eq("counter", counter),
    )
    .unique();
}

const claimResult = v.union(
  v.object({ ok: v.literal(true), used: v.number() }),
  v.object({
    ok: v.literal(false),
    reason: v.union(v.literal("user"), v.literal("global"), v.literal("access")),
  }),
);

/** Take one free message for `userId` today, or say which cap stops it.
 *  A refused claim counts toward nothing. The seat is re-read in this same
 *  transaction (membership/guard isStillAllowed), so a member removed
 *  after the turn was queued is refused with reason "access" and no
 *  counter moves: the check and the bump commit together or not at all. */
export const claimFreeMessage = internalMutation({
  args: {
    userId: v.string(),
    now: v.number(),
    dailyLimit: v.number(),
    globalDailyLimit: v.number(),
  },
  returns: claimResult,
  handler: async (ctx, args) => {
    if (!(await isStillAllowed(ctx, args.userId))) {
      return { ok: false as const, reason: "access" as const };
    }
    const day = utcDay(args.now);
    const [userRow, globalRow] = await Promise.all([
      readCounter(ctx.db, day, userCounter(args.userId)),
      readCounter(ctx.db, day, GLOBAL_COUNTER),
    ]);
    const userUsed = userRow?.count ?? 0;
    const decision = decideFreeCap({
      userUsed,
      globalUsed: globalRow?.count ?? 0,
      dailyLimit: args.dailyLimit,
      globalDailyLimit: args.globalDailyLimit,
    });
    if (!decision.ok) return decision;

    if (userRow) {
      await ctx.db.patch(userRow._id, { count: userRow.count + 1 });
    } else {
      await ctx.db.insert("freeUsageDaily", {
        day,
        counter: userCounter(args.userId),
        count: 1,
      });
    }
    if (globalRow) {
      await ctx.db.patch(globalRow._id, { count: globalRow.count + 1 });
    } else {
      await ctx.db.insert("freeUsageDaily", {
        day,
        counter: GLOBAL_COUNTER,
        count: 1,
      });
    }
    return { ok: true as const, used: userUsed + 1 };
  },
});

/** Drop counters older than a week, a batch at a time. */
export const pruneFreeUsage = internalMutation({
  args: { now: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const now = args.now ?? Date.now();
    const cutoff = utcDay(now - KEEP_DAYS * DAY_MS);
    const stale = await ctx.db
      .query("freeUsageDaily")
      .withIndex("by_day_and_counter", (q) => q.lt("day", cutoff))
      .take(PRUNE_BATCH);
    for (const row of stale) await ctx.db.delete(row._id);
    if (stale.length === PRUNE_BATCH) {
      await ctx.scheduler.runAfter(0, internal.freeTier.usage.pruneFreeUsage, {
        now,
      });
    }
    return null;
  },
});

export type FreeTierStatus =
  | { active: false }
  | {
      active: true;
      modelKey: FreeModelKey;
      /** The OpenRouter model that actually serves free turns. */
      slug: string;
      dailyLimit: number;
      used: number;
      remaining: number;
    };

/** Whether the signed-in user is on the free tier and how much is left of
 *  `day` (the client's current UTC day, passed in so this query stays
 *  cacheable). Billing-on deployments also need the plan, which the client
 *  already has: a paid plan on the shared key isn't capped. */
export const status = query({
  args: { day: v.string() },
  handler: async (ctx, { day }): Promise<FreeTierStatus | null> => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) return null;
    if (!process.env.OPENROUTER_API_KEY) return { active: false };
    const ownKey = await ctx.db
      .query("userModelKeys")
      .withIndex("by_userId_and_provider", (q) =>
        q.eq("userId", identity.subject).eq("provider", "openrouter"),
      )
      .unique();
    if (ownKey?.status === "valid") return { active: false };

    const config = readFreeTierConfig();
    const [override, counter] = await Promise.all([
      readTierOverride(ctx.db, config.modelKey),
      readCounter(ctx.db, day, userCounter(identity.subject)),
    ]);
    const used = counter?.count ?? 0;
    return {
      active: true,
      modelKey: config.modelKey,
      slug: override?.slug ?? MODEL_IDS[config.modelKey],
      dailyLimit: config.dailyLimit,
      used,
      remaining: Math.max(0, config.dailyLimit - used),
    };
  },
});
