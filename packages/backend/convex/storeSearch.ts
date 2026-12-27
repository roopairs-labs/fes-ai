import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation } from "./_generated/server";
import { action, requireMember } from "./membership/guard";
import { searchCatalog, type Product } from "./procurement/catalog";
import { takeSearches, TOO_MANY_SEARCHES } from "./storeSearch/quota";
import { askStores } from "./storeSearch/stores";
import { checkTerm } from "./storeSearch/term";

export const takeSearch = internalMutation({
  args: { userId: v.string() },
  handler: async (ctx, { userId }) => {
    if (!(await takeSearches(ctx, userId, 1)))
      throw new ConvexError(TOO_MANY_SEARCHES);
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
    const check = checkTerm(args.term);
    if (!check.ok) throw new ConvexError(check.message);
    await ctx.runMutation(internal.storeSearch.takeSearch, { userId });
    try {
      return await searchCatalog(check.term, args.store);
    } catch {
      throw new ConvexError(
        "Store search is unavailable. Try again or paste a product link in Orders.",
      );
    }
  },
});

/** Runs the search a card in a chat is waiting on, once the person presses
 *  Search, and saves the stores' answers on that card. */
export const fromCard = action({
  args: { messageId: v.id("messages"), waitingFor: v.string(), term: v.string() },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const { userId } = await requireMember(ctx);
    const check = checkTerm(args.term);
    if (!check.ok) throw new ConvexError(check.message);
    const card = { messageId: args.messageId, waitingFor: args.waitingFor, userId };
    const askedAt: number = await ctx.runMutation(internal.storeSearch.card.start, card);
    const stores = await askStores(check.term);
    await ctx.runMutation(internal.storeSearch.card.fill, { ...card, askedAt, term: check.term, stores });
    if (stores.every(({ status }) => status === "failed")) {
      throw new ConvexError("None of the stores answered. Try again in a minute.");
    }
    return null;
  },
});
