import { Autumn } from "autumn-js";

import { internal } from "../_generated/api";
import type { ActionCtx } from "../_generated/server";
import { isPaidCustomer } from "../inference/billing";
import type { ResolvedModelKey } from "../modelKeys/resolve";
import type { FreeJob } from "./jobs";

/* Runs the jobs in ./jobs.ts. Apart from it because this asks the billing
   service, which would make every small save in that file load its client. */

type KeyedJob = FreeJob & {
  keySource: Extract<ResolvedModelKey, { ok: true }>["source"];
};

/** `countedOn` is the day a job counts toward, if it counts. */
type Turn = { allowed: boolean; countedOn?: string };

async function takeTurn(ctx: ActionCtx, { keySource, ...free }: KeyedJob): Promise<Turn> {
  if (keySource === "user") return { allowed: true };
  const countedOn = await ctx.runMutation(internal.freeTier.jobs.claimFreeJob, free);
  if (countedOn) return { allowed: true, countedOn };
  // Only now, so that a paid plan's jobs don't all wait for the billing service.
  const secretKey = process.env.AUTUMN_SECRET_KEY;
  if (!secretKey) return { allowed: false };
  return {
    allowed: await isPaidCustomer({ autumn: new Autumn({ secretKey }), customerId: free.userId }),
  };
}

/** Counts the job against today's limit. False when it may not run: ask right
 *  before the model request, so a job with nothing to do isn't counted. */
export async function mayRunFreeJob(ctx: ActionCtx, job: KeyedJob): Promise<boolean> {
  return (await takeTurn(ctx, job)).allowed;
}

/** Counts the job, runs it, and gives it back if it throws. Null when it may
 *  not run. */
export async function runFreeJob<Result>(
  ctx: ActionCtx,
  job: KeyedJob,
  run: () => Promise<Result>,
): Promise<{ result: Result } | null> {
  const { allowed, countedOn } = await takeTurn(ctx, job);
  if (!allowed) return null;
  try {
    return { result: await run() };
  } catch (error) {
    if (countedOn) {
      const { userId, job: name } = job;
      await ctx.runMutation(internal.freeTier.jobs.returnFreeJob, {
        userId,
        job: name,
        day: countedOn,
      });
    }
    throw error;
  }
}
