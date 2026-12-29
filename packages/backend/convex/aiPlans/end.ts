import type { MutationCtx } from "../_generated/server";
import { removeConnection } from "./rows";

/** Removes every plan a person connected, any sign-in in progress and the order
 *  they arranged things in: their seat ended (membership/members.ts) or their
 *  account was deleted (membership/accountEvents.ts). */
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
  for await (const { _id } of ctx.db
    .query("aiPlanOrders")
    .withIndex("by_userId", (q) => q.eq("userId", userId))) {
    await ctx.db.delete(_id);
  }
}
