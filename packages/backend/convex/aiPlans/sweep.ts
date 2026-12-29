import { internalMutation } from "../_generated/server";
import { restartLostRevokes } from "./revoke";

const SWEEP_LIMIT = 100;
/** The last poll of a sign-in that ran out still has to say so. */
const GRACE_MS = 60_000;

/** Cron (crons.ts, every 10 minutes). */
export const run = internalMutation({
  args: {},
  handler: async (ctx): Promise<null> => {
    const expired = await ctx.db
      .query("aiPlanSignIns")
      .withIndex("by_expiresAt", (q) => q.lt("expiresAt", Date.now() - GRACE_MS))
      .take(SWEEP_LIMIT);
    for (const { _id } of expired) await ctx.db.delete(_id);
    await restartLostRevokes(ctx);
    return null;
  },
});
