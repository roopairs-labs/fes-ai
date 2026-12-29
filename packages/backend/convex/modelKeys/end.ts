import type { MutationCtx } from "../_generated/server";
import { countRemoval, findKey } from "./manage";
import { MODEL_KEY_PROVIDERS } from "./providers";

/** Deletes every key a person saved, switched on or not: their seat ended
 *  (membership/members.ts) or their account was deleted
 *  (membership/accountEvents.ts). A key still being checked isn't saved. */
export async function endKeys(ctx: MutationCtx, userId: string) {
  for (const provider of MODEL_KEY_PROVIDERS) {
    const row = await findKey(ctx, userId, provider);
    if (row) await ctx.db.delete(row._id);
    await countRemoval(ctx, userId, provider);
  }
}

/** What was counted about a person's keys. For a deleted account only, after
 *  its keys have ended. */
export async function forgetKeyCounts(ctx: MutationCtx, userId: string) {
  for await (const { _id } of ctx.db
    .query("modelKeyRemovals")
    .withIndex("by_userId_and_provider", (q) => q.eq("userId", userId))) {
    await ctx.db.delete(_id);
  }
  for await (const { _id } of ctx.db
    .query("modelKeyQuota")
    .withIndex("by_userId", (q) => q.eq("userId", userId))) {
    await ctx.db.delete(_id);
  }
}
