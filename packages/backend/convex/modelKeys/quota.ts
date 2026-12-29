import { ConvexError, v } from "convex/values";

import { internal } from "../_generated/api";
import { internalMutation, type ActionCtx } from "../_generated/server";
import { assertStillHere } from "./access";

/* Saving a key and Check again both ask OpenRouter about it, so each person
   gets so many a minute for the two together. What a chat asks on its own
   isn't counted. */

const WINDOW_MS = 60_000;
const MAX_CHECKS = 12;

/** Takes one check from this person's minute. False when none are left. */
export const take = internalMutation({
  args: { userId: v.string() },
  handler: async (ctx, { userId }): Promise<boolean> => {
    await assertStillHere(ctx, userId);
    const last = await ctx.db
      .query("modelKeyQuota")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .unique();
    const now = Date.now();
    const open = last && now - last.start < WINDOW_MS ? last : { start: now, count: 0 };
    if (open.count >= MAX_CHECKS) return false;
    const window = { start: open.start, count: open.count + 1 };
    if (last) await ctx.db.patch(last._id, window);
    else await ctx.db.insert("modelKeyQuota", { userId, ...window });
    return true;
  },
});

/** The same, refused in words the person can read. */
export async function takeOrRefuse(ctx: ActionCtx, userId: string) {
  const taken: boolean = await ctx.runMutation(internal.modelKeys.quota.take, { userId });
  if (!taken) throw new ConvexError("Too many key checks. Please wait a minute.");
}
