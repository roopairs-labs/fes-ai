import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation } from "./_generated/server";
import { action, requireMember } from "./membership/guard";
import { searchCatalog, type Product } from "./procurement/catalog";
import { text } from "./procurement/policy";

export const takeSearch = internalMutation({
  args: { userId: v.string() },
  handler: async (ctx, { userId }) => {
    const last = await ctx.db
      .query("storeSearchQuota")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .unique();
    const now = Date.now();
    const fresh = !last || now - last.start >= 60_000;
    if (last && !fresh && last.count >= 12)
      throw new ConvexError("Too many searches. Please wait a minute.");
    const window = fresh
      ? { start: now, count: 1 }
      : { start: last.start, count: last.count + 1 };
    if (last) await ctx.db.patch(last._id, window);
    else await ctx.db.insert("storeSearchQuota", { userId, ...window });
  },
});

export const products = action({
  args: {
    term: v.string(),
    store: v.union(
      v.literal("homedepot"),
      v.literal("amazon"),
      v.literal("lowes"),
    ),
  },
  handler: async (ctx, args): Promise<Product[]> => {
    const { userId } = await requireMember(ctx);
    const term = text(args.term, "search term", 120);
    if (term.length < 2 || /@|https?:\/\//i.test(term))
      throw new ConvexError(
        "Search by keyword or model number, not a link or email.",
      );
    await ctx.runMutation(internal.storeSearch.takeSearch, { userId });
    try {
      return await searchCatalog(term, args.store);
    } catch {
      throw new ConvexError(
        "Store search is unavailable. Try again or paste a product link in Orders.",
      );
    }
  },
});
