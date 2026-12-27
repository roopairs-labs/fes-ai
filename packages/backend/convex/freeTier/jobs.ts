import { v } from "convex/values";
import { Autumn } from "autumn-js";

import { internal } from "../_generated/api";
import {
  internalMutation,
  internalQuery,
  type ActionCtx,
  type DatabaseReader,
} from "../_generated/server";
import { isPaidCustomer } from "../inference/billing";
import { resolveOpenRouterKey, type ResolvedModelKey } from "../modelKeys/resolve";
import { readFreeTierConfig, utcDay } from "./policy";
import { addToCounter, readCounter } from "./usage";

/* What the shared key does besides answering messages. Each job has a daily
   limit per person, well above ordinary use, so nobody can spend the key's
   budget for everyone. Someone's own key has no limit, and neither does a
   paid plan. The counts are rows in freeUsageDaily, next to the messages'. */

/** How many of each one person gets per UTC day. A summary costs the most:
 *  a chat gets its first at about 100,000 tokens. */
const FREE_JOB_LIMITS = { voice: 100, summary: 10 } as const;
type FreeJob = keyof typeof FREE_JOB_LIMITS;

type JobToday = { userId: string; job: FreeJob; day: string };
const jobToday = {
  userId: v.string(),
  job: v.union(v.literal("voice"), v.literal("summary")),
  day: v.string(),
};

const counterFor = ({ job, userId }: JobToday) => `${job}:${userId}`;

async function hasLeft(db: DatabaseReader, today: JobToday): Promise<boolean> {
  if (readFreeTierConfig().dailyLimit === 0) return false;
  const row = await readCounter(db, today.day, counterFor(today));
  return (row?.count ?? 0) < FREE_JOB_LIMITS[today.job];
}

export const hasFreeJob = internalQuery({
  args: jobToday,
  returns: v.boolean(),
  handler: async (ctx, today) => await hasLeft(ctx.db, today),
});

/** Take one of today's, or say there are none left. */
export const claimFreeJob = internalMutation({
  args: jobToday,
  returns: v.boolean(),
  handler: async (ctx, today) => {
    if (!(await hasLeft(ctx.db, today))) return false;
    await addToCounter(ctx, today.day, counterFor(today), 1);
    return true;
  },
});

/** Counts the job against today's limit. False when it may not run: ask right
 *  before the model request, so a job with nothing to do isn't counted. */
export async function mayRunFreeJob(
  ctx: ActionCtx,
  {
    userId,
    job,
    keySource,
  }: {
    userId: string;
    job: FreeJob;
    keySource: Extract<ResolvedModelKey, { ok: true }>["source"];
  },
): Promise<boolean> {
  if (keySource === "user") return true;
  const today = { userId, job, day: utcDay(Date.now()) };
  if (await ctx.runMutation(internal.freeTier.jobs.claimFreeJob, today)) return true;
  // Only now, so that a paid plan's jobs don't all wait for the billing service.
  const secretKey = process.env.AUTUMN_SECRET_KEY;
  if (!secretKey) return false;
  return await isPaidCustomer({ autumn: new Autumn({ secretKey }), customerId: userId });
}

/** Whether today's limit is reached, for a caller that has to say so before
 *  the job is scheduled. Counts nothing. */
export async function freeJobsUsedUp(
  ctx: ActionCtx,
  { userId, job }: { userId: string; job: FreeJob },
): Promise<boolean> {
  const key = await resolveOpenRouterKey(ctx, userId);
  if (!key.ok || key.source === "user") return false;
  const today = { userId, job, day: utcDay(Date.now()) };
  return !(await ctx.runQuery(internal.freeTier.jobs.hasFreeJob, today));
}
