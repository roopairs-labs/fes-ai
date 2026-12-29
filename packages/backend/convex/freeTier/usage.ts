import { v } from "convex/values";

import { internal } from "../_generated/api";
import { holdOn } from "../aiPlans/controls";
import {
  internalMutation,
  type DatabaseReader,
  type MutationCtx,
  type QueryCtx,
} from "../_generated/server";
import { MODEL_IDS } from "../inference/modelTiers";
import { readTierOverride } from "../models";
import {
  decideFreeCap,
  nextShare,
  poolLimit,
  readFreeTierConfig,
  utcDay,
  type FreeModelKey,
  type FreePool,
  type FreeShare,
} from "./policy";
import { activeMembershipFor, isStillAllowed, query } from "../membership/guard";

/* The free tier's counters (rules in ./policy.ts). Each user has a count of
   the messages they bring that are used, and a workspace's is its active
   members' added up, so nothing has to be moved when someone joins or leaves.
   One mutation checks and bumps a user's and the global count, so two people
   racing can't both take the last message: Convex reruns the loser against
   the new count. */

const GLOBAL_COUNTER = "global";
/* Members read for one pool. A team this size runs into the limit for the
   whole deployment (2,000 by default) long before its own. */
const POOL_MEMBERS_MAX = 500;
const KEEP_DAYS = 7;
const PRUNE_BATCH = 256;
const DAY_MS = 24 * 60 * 60 * 1000;

function userCounter(userId: string): string {
  return `user:${userId}`;
}

function returnedCounter(userId: string): string {
  return `returned:${userId}`;
}

export function readCounter(db: DatabaseReader, day: string, counter: string) {
  return db
    .query("freeUsageDaily")
    .withIndex("by_day_and_counter", (q) =>
      q.eq("day", day).eq("counter", counter),
    )
    .unique();
}

export async function addToCounter(
  ctx: MutationCtx,
  day: string,
  counter: string,
  change: 1 | -1,
) {
  const row = await readCounter(ctx.db, day, counter);
  const count = Math.max(0, (row?.count ?? 0) + change);
  if (row) await ctx.db.patch(row._id, { count });
  else await ctx.db.insert("freeUsageDaily", { day, counter, count });
}

/** The pool `userId` draws on: their workspace's, or their own without a seat. */
async function readPool(
  ctx: QueryCtx | MutationCtx,
  userId: string,
  day: string,
): Promise<FreePool & { own: FreeShare; teammates: FreeShare[] }> {
  const seat = await activeMembershipFor(ctx, userId);
  const seats = seat
    ? await ctx.db
        .query("memberships")
        .withIndex("by_workspace_status_role", (q) =>
          q.eq("workspaceId", seat.workspaceId).eq("status", "active"),
        )
        .take(POOL_MEMBERS_MAX)
    : [];
  const others = new Set(seats.map((row) => row.userId));
  others.delete(userId);
  const readShare = async (id: string): Promise<FreeShare> => {
    const row = await readCounter(ctx.db, day, userCounter(id));
    return { userId: id, used: row?.count ?? 0 };
  };
  const [own, ...teammates] = await Promise.all([
    readShare(userId),
    ...[...others].map(readShare),
  ]);
  return {
    members: 1 + teammates.length,
    used: teammates.reduce((sum, share) => sum + share.used, own.used),
    own,
    teammates,
  };
}

const claimResult = v.union(
  v.object({ ok: v.literal(true), used: v.number() }),
  v.object({
    ok: v.literal(false),
    reason: v.union(
      v.literal("user"),
      v.literal("workspace"),
      v.literal("global"),
      v.literal("access"),
    ),
  }),
);

/** Take one free message for `userId` today, or say which cap stops it.
 *  A refused claim counts toward nothing. The seat is re-read in this same
 *  transaction (membership/guard isStillAllowed), so a member removed
 *  after the turn was queued is refused with reason "access" and no
 *  counter moves: the check and the bump commit together or not at all.
 *  `streamId` ties the message to the reply that took it, and to whose share
 *  it came out of (returnFreeMessage).
 *  It is optional only for a turn that was already running at the deploy. */
export const claimFreeMessage = internalMutation({
  args: {
    userId: v.string(),
    streamId: v.optional(v.string()),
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
    const [pool, globalRow] = await Promise.all([
      readPool(ctx, args.userId, day),
      readCounter(ctx.db, day, GLOBAL_COUNTER),
    ]);
    const decision = decideFreeCap({
      pool,
      globalUsed: globalRow?.count ?? 0,
      dailyLimit: args.dailyLimit,
      globalDailyLimit: args.globalDailyLimit,
    });
    if (!decision.ok) return decision;

    const { userId } = nextShare(pool.own, pool.teammates, args.dailyLimit);
    await addToCounter(ctx, day, userCounter(userId), 1);
    await addToCounter(ctx, day, GLOBAL_COUNTER, 1);
    if (args.streamId) {
      await ctx.db.insert("freeMessageClaims", {
        streamId: args.streamId,
        userId,
        day,
      });
    }
    return { ok: true as const, used: pool.used + 1 };
  },
});

/** Give back the free message this run of a reply took, because it failed.
 *  Works once per run, and does nothing for a run that took none: the
 *  person's own key, a paid plan, a refused claim. It goes back to the share
 *  it came out of, and each share gets back at most a day's allowance a day,
 *  since a reply can fail after steps the shared key already paid for. */
export async function returnFreeMessage(
  ctx: MutationCtx,
  streamId: string | undefined,
): Promise<void> {
  if (!streamId) return;
  const claim = await ctx.db
    .query("freeMessageClaims")
    .withIndex("by_streamId", (q) => q.eq("streamId", streamId))
    .first();
  if (!claim) return;
  await ctx.db.delete(claim._id);

  const { day, userId } = claim;
  const returned = await readCounter(ctx.db, day, returnedCounter(userId));
  if ((returned?.count ?? 0) >= readFreeTierConfig().dailyLimit) return;
  await addToCounter(ctx, day, returnedCounter(userId), 1);
  await addToCounter(ctx, day, userCounter(userId), -1);
  await addToCounter(ctx, day, GLOBAL_COUNTER, -1);
}

/** returnFreeMessage for the turn's own action. */
export const returnForStream = internalMutation({
  args: { streamId: v.string() },
  returns: v.null(),
  handler: async (ctx, { streamId }) => {
    await returnFreeMessage(ctx, streamId);
    return null;
  },
});

/** Drop counters and claims older than a week, a batch at a time. */
export const pruneFreeUsage = internalMutation({
  args: { now: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const now = args.now ?? Date.now();
    const cutoff = utcDay(now - KEEP_DAYS * DAY_MS);
    const [counters, claims] = await Promise.all([
      ctx.db
        .query("freeUsageDaily")
        .withIndex("by_day_and_counter", (q) => q.lt("day", cutoff))
        .take(PRUNE_BATCH),
      ctx.db
        .query("freeMessageClaims")
        .withIndex("by_day", (q) => q.lt("day", cutoff))
        .take(PRUNE_BATCH),
    ]);
    for (const row of [...counters, ...claims]) await ctx.db.delete(row._id);
    if (counters.length === PRUNE_BATCH || claims.length === PRUNE_BATCH) {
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
      /** How many people share these messages: the workspace's active
       *  members, or 1. The counts below are for all of them together. */
      members: number;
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
    if (ownKey?.status === "valid" && !(await holdOn(ctx, identity.subject, ownKey))) {
      return { active: false };
    }

    const config = readFreeTierConfig();
    const [override, pool] = await Promise.all([
      readTierOverride(ctx.db, config.modelKey),
      readPool(ctx, identity.subject, day),
    ]);
    const dailyLimit = poolLimit(config.dailyLimit, pool.members);
    return {
      active: true,
      modelKey: config.modelKey,
      slug: override?.slug ?? MODEL_IDS[config.modelKey],
      members: pool.members,
      dailyLimit,
      used: pool.used,
      remaining: Math.max(0, dailyLimit - pool.used),
    };
  },
});
