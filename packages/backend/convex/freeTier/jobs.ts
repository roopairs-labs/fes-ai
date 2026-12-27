import { ConvexError, v } from "convex/values";

import { internalMutation, type MutationCtx } from "../_generated/server";
import { readFreeTierConfig, utcDay, utcDayEnd } from "./policy";
import { addToCounter, readCounter } from "./usage";

/* What the shared key does besides answering messages. Each job has a daily
   limit per person, well above ordinary use, so nobody can spend the key's
   budget for everyone. Someone's own key has no limit, and neither does a
   paid plan (runJob.ts). The counts are rows in freeUsageDaily, next to the
   messages'. */

/** How many of each one person gets per UTC day. A summary costs the most:
 *  a chat gets its first at about 100,000 tokens. */
const FREE_JOB_LIMITS = { voice: 100, summary: 10, title: 100 } as const;
export type FreeJob = { userId: string; job: keyof typeof FREE_JOB_LIMITS };

const freeJob = {
  userId: v.string(),
  job: v.union(v.literal("voice"), v.literal("summary"), v.literal("title")),
};
const counterFor = ({ job, userId }: FreeJob) => `${job}:${userId}`;
const returnedFor = (free: FreeJob) => `returned:${counterFor(free)}`;

async function hasLeft(ctx: MutationCtx, free: FreeJob, day: string): Promise<boolean> {
  if (readFreeTierConfig().dailyLimit === 0) return false;
  const row = await readCounter(ctx.db, day, counterFor(free));
  return (row?.count ?? 0) < FREE_JOB_LIMITS[free.job];
}

/** Take one of today's. Returns the day it counts toward, or null when there
 *  are none left. */
export const claimFreeJob = internalMutation({
  args: freeJob,
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, free) => {
    const day = utcDay(Date.now());
    if (!(await hasLeft(ctx, free, day))) return null;
    await addToCounter(ctx, day, counterFor(free), 1);
    return day;
  },
});

/** Give back a job that failed. Each person gets back at most a day's limit a
 *  day, since the shared key can have paid for one that failed. */
export const returnFreeJob = internalMutation({
  args: { ...freeJob, day: v.string() },
  returns: v.null(),
  handler: async (ctx, { day, ...free }) => {
    const returned = await readCounter(ctx.db, day, returnedFor(free));
    if ((returned?.count ?? 0) >= FREE_JOB_LIMITS[free.job]) return null;
    await addToCounter(ctx, day, returnedFor(free), 1);
    await addToCounter(ctx, day, counterFor(free), -1);
    return null;
  },
});

/** Whether a job started now would be refused, so it needn't start. Counts
 *  nothing. With billing on only the job itself can ask about the plan. */
export async function freeJobsUsedUp(ctx: MutationCtx, free: FreeJob): Promise<boolean> {
  if (process.env.AUTUMN_SECRET_KEY) return false;
  if (await hasLeft(ctx, free, utcDay(Date.now()))) return false;
  const ownKey = await ctx.db
    .query("userModelKeys")
    .withIndex("by_userId_and_provider", (q) =>
      q.eq("userId", free.userId).eq("provider", "openrouter"),
    )
    .unique();
  return ownKey?.status !== "valid";
}

/** The error for a job that may not run. The web app adds the time to `usedUp`
 *  on the reader's own clock (apps/v2/lib/free-tier.ts refusalMessage). `closed`
 *  is for a deployment that gives no free use, where waiting doesn't help. */
export function freeJobRefusal(
  code: string,
  { usedUp, closed }: { usedUp: string; closed: string },
) {
  if (readFreeTierConfig().dailyLimit === 0) {
    return new ConvexError({ code, message: closed });
  }
  return new ConvexError({ code, message: usedUp, resetsAt: utcDayEnd(Date.now()) });
}
