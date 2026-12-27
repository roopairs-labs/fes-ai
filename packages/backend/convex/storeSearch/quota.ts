import type { MutationCtx } from "../_generated/server";

/* Store searches are limited per person, in chat and on the search box
   together. One search is one store asked. */

const WINDOW_MS = 60_000;
const MAX_SEARCHES = 12;

export const TOO_MANY_SEARCHES = "Too many searches. Please wait a minute.";

/** Takes `count` searches from this person's minute, all or none. False when
 *  fewer are left. */
export async function takeSearches(ctx: MutationCtx, userId: string, count: number): Promise<boolean> {
  const last = await ctx.db
    .query("storeSearchQuota")
    .withIndex("by_userId", (q) => q.eq("userId", userId))
    .unique();
  const now = Date.now();
  const open = last && now - last.start < WINDOW_MS ? last : { start: now, count: 0 };
  const used = open.count + count;
  if (used > MAX_SEARCHES) return false;
  const window = { start: open.start, count: used };
  if (last) await ctx.db.patch(last._id, window);
  else await ctx.db.insert("storeSearchQuota", { userId, ...window });
  return true;
}
