import { v } from "convex/values";

import type { Id } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import { mutation, query, requireMember } from "./membership/guard";
import { modulePreferencesValidator } from "./modulePreferences/tables";

/* The caller's own chat-first module choices for their active workspace.
   Both ids come from the seat, never from args, so a member can only read or
   write their own row in the workspace they sit in. Saving changes what the
   member sees, not what they may do. */

async function findRow(ctx: QueryCtx, workspaceId: Id<"workspaces">, userId: string) {
  return await ctx.db
    .query("modulePreferences")
    .withIndex("by_workspaceId_and_userId", (q) =>
      q.eq("workspaceId", workspaceId).eq("userId", userId),
    )
    .unique();
}

/** null until the member saves a choice; chat-only is { orders: false, requests: false }. */
export const get = query({
  args: {},
  returns: v.union(v.null(), modulePreferencesValidator),
  handler: async (ctx) => {
    const { workspaceId, userId } = await requireMember(ctx);
    const row = await findRow(ctx, workspaceId, userId);
    return row ? { orders: row.orders, requests: row.requests } : null;
  },
});

/** Idempotent: saving the stored choice again writes nothing. */
export const save = mutation({
  args: modulePreferencesValidator.fields,
  returns: v.null(),
  handler: async (ctx, { orders, requests }) => {
    const { workspaceId, userId } = await requireMember(ctx);
    const row = await findRow(ctx, workspaceId, userId);
    if (!row) {
      await ctx.db.insert("modulePreferences", {
        workspaceId,
        userId,
        orders,
        requests,
        updatedAt: Date.now(),
      });
    } else if (row.orders !== orders || row.requests !== requests) {
      await ctx.db.patch(row._id, { orders, requests, updatedAt: Date.now() });
    }
    return null;
  },
});
