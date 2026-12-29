import { v } from "convex/values";
import { Autumn } from "autumn-js";

import { internal } from "../_generated/api";
import { holdOn } from "../aiPlans/controls";
import { internalMutation, type ActionCtx, type MutationCtx } from "../_generated/server";
import { activeBillingTarget } from "../billing/workspace";
import { isPaidCustomer } from "../inference/billing";
import type { ResolvedModelKey } from "../modelKeys/resolve";
import { readFreeTierConfig, utcDay } from "./policy";
import { addToCounter, readCounter } from "./usage";

/* What the shared key does besides answering messages. Each job has a daily
   limit per person, well above ordinary use, so nobody can spend the key's
   budget for everyone. Someone's own key has no limit, and neither does a
   paid plan. The counts are rows in freeUsageDaily, next to the messages'. */

/** How many of each one person gets per UTC day. A summary costs the most:
 *  a chat gets its first at about 100,000 tokens. */
const FREE_JOB_LIMITS = { voice: 100, summary: 10, title: 100 } as const;
type FreeJob = { userId: string; job: keyof typeof FREE_JOB_LIMITS };

const counterFor = ({ job, userId }: FreeJob) => `${job}:${userId}`;

async function hasLeft(ctx: MutationCtx, free: FreeJob, day: string): Promise<boolean> {
  if (readFreeTierConfig().dailyLimit === 0) return false;
  const row = await readCounter(ctx.db, day, counterFor(free));
  return (row?.count ?? 0) < FREE_JOB_LIMITS[free.job];
}

/** Take one of today's, or say there are none left. */
export const claimFreeJob = internalMutation({
  args: {
    userId: v.string(),
    job: v.union(v.literal("voice"), v.literal("summary"), v.literal("title")),
  },
  returns: v.boolean(),
  handler: async (ctx, free) => {
    const day = utcDay(Date.now());
    if (!(await hasLeft(ctx, free, day))) return false;
    await addToCounter(ctx, day, counterFor(free), 1);
    return true;
  },
});

/** Counts the job against today's limit. False when it may not run: ask right
 *  before the model request, so a job with nothing to do isn't counted. */
export async function mayRunFreeJob(
  ctx: ActionCtx,
  {
    keySource,
    billingCustomerId,
    ...free
  }: FreeJob & {
    keySource: Extract<ResolvedModelKey, { ok: true }>["source"];
    billingCustomerId?: string | null;
  },
): Promise<boolean> {
  if (keySource === "user") return true;
  const secretKey = process.env.AUTUMN_SECRET_KEY;
  const customerId = secretKey && (billingCustomerId === undefined
    ? (await activeBillingTarget(ctx, free.userId))?.customerId
    : billingCustomerId);
  if (secretKey && !customerId && billingCustomerId === undefined) return false;
  if (await ctx.runMutation(internal.freeTier.jobs.claimFreeJob, free)) return true;
  return secretKey && customerId
    ? await isPaidCustomer({ autumn: new Autumn({ secretKey }), customerId })
    : false;
}

/** Whether a job started now would be refused, so it needn't start. Counts
 *  nothing. With billing on only the job itself can ask about the plan. */
export async function freeJobsUsedUp(
  ctx: MutationCtx,
  free: FreeJob,
  { unpaid = false }: { unpaid?: boolean } = {},
): Promise<boolean> {
  if (process.env.AUTUMN_SECRET_KEY && !unpaid) return false;
  if (await hasLeft(ctx, free, utcDay(Date.now()))) return false;
  const ownKey = await ctx.db
    .query("userModelKeys")
    .withIndex("by_userId_and_provider", (q) =>
      q.eq("userId", free.userId).eq("provider", "openrouter"),
    )
    .unique();
  return ownKey?.status !== "valid" || (await holdOn(ctx, free.userId, ownKey)) !== null;
}
