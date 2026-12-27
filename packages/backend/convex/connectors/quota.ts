import { ConvexError, v } from "convex/values";

import { internal } from "../_generated/api";
import { internalMutation, type ActionCtx } from "../_generated/server";
import { TOO_MANY_SEARCHES } from "../storeSearch/quota";
import { connectorRequestValidator, type ConnectorRequest } from "./validators";

/* Everyone's requests to Composio carry the one key this app has, so each
   person gets so many a minute. Each kind is counted on its own: searching
   never uses up the tries somebody needs to finish a sign-in. */

const WINDOW_MS = 60_000;

const PER_MINUTE: Record<ConnectorRequest, number> = {
  // The search box asks again while somebody types.
  search: 60,
  connect: 12,
  finish: 12,
  revisit: 12,
  // One refresh can ask about every app on our list.
  refresh: 5,
};

const TOO_MANY_TRIES = "Too many tries. Please wait a minute.";

/** Takes one request from this person's minute. False when none are left. */
export const take = internalMutation({
  args: { userId: v.string(), kind: connectorRequestValidator },
  handler: async (ctx, { userId, kind }): Promise<boolean> => {
    const last = await ctx.db
      .query("connectorQuota")
      .withIndex("by_userId_and_kind", (q) => q.eq("userId", userId).eq("kind", kind))
      .unique();
    const now = Date.now();
    const open = last && now - last.start < WINDOW_MS ? last : { start: now, count: 0 };
    if (open.count >= PER_MINUTE[kind]) return false;
    const window = { start: open.start, count: open.count + 1 };
    if (last) await ctx.db.patch(last._id, window);
    else await ctx.db.insert("connectorQuota", { userId, kind, ...window });
    return true;
  },
});

/** The same for something the person asked for: refused in words they can read. */
export async function takeOrRefuse(ctx: ActionCtx, userId: string, kind: ConnectorRequest) {
  const taken: boolean = await ctx.runMutation(internal.connectors.quota.take, { userId, kind });
  if (!taken) throw new ConvexError(kind === "search" ? TOO_MANY_SEARCHES : TOO_MANY_TRIES);
}
