import type { MutationCtx } from "../_generated/server";
import { removeConnection } from "./rows";

/** Removes every plan a person connected, and any sign-in in progress: their
 *  seat ended (membership/members.ts) or their account was deleted
 *  (membership/accountEvents.ts). */
export async function endPlans(ctx: MutationCtx, userId: string) {
  for await (const row of ctx.db
    .query("aiPlanConnections")
    .withIndex("by_userId_and_provider", (q) => q.eq("userId", userId))) {
    await removeConnection(ctx, row);
  }
  for await (const { _id } of ctx.db
    .query("aiPlanSignIns")
    .withIndex("by_userId_and_provider", (q) => q.eq("userId", userId))) {
    await ctx.db.delete(_id);
  }
}
