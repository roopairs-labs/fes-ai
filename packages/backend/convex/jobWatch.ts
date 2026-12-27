import {
  getFunctionName,
  makeFunctionReference,
  type FunctionArgs,
  type FunctionReference,
} from "convex/server";
import { v } from "convex/values";

import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalMutation, type MutationCtx } from "./_generated/server";

const LOOK_EVERY_MS = 60 * 1000;

/**
 * Convex runs an action at most once, so one that dies never reports back, and
 * whatever shows its progress would wait for good. Call this in the mutation
 * that schedules the action: `settle` runs within a minute or so of the action
 * ending without a result, and never if it finishes.
 */
export async function settleIfJobDies<
  Settle extends FunctionReference<"mutation", "internal">,
>(
  ctx: MutationCtx,
  job: Id<"_scheduled_functions">,
  settle: Settle,
  args: FunctionArgs<Settle>,
): Promise<void> {
  await ctx.scheduler.runAfter(LOOK_EVERY_MS, internal.jobWatch.look, {
    job,
    settle: getFunctionName(settle),
    args,
  });
}

export const look = internalMutation({
  args: {
    job: v.id("_scheduled_functions"),
    settle: v.string(),
    args: v.record(v.string(), v.any()),
  },
  handler: async (ctx, watch): Promise<null> => {
    const state = (await ctx.db.system.get(watch.job))?.state.kind;
    if (state === "pending" || state === "inProgress") {
      await ctx.scheduler.runAfter(LOOK_EVERY_MS, internal.jobWatch.look, watch);
    } else if (state === "failed" || state === "canceled") {
      await ctx.runMutation(makeFunctionReference<"mutation">(watch.settle), watch.args);
      console.warn("job_died", { job: watch.job, state, settle: watch.settle });
    }
    return null;
  },
});
