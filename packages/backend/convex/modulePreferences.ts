import { v } from "convex/values";

import type { Id } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import { appError, existingSeatMutation, membershipError, query, resolveIdentity } from "./membership/guard";
import { modulePreferencesValidator } from "./modulePreferences/tables";

/* The caller's own chat-first module choices for their active workspace.
   Both ids come from the seat. The expected workspace is only a stale-save
   check, never a selector. Saving changes what the member sees, not what
   they may do. */

async function findRow(ctx: QueryCtx, workspaceId: Id<"workspaces">, userId: string) {
  return await ctx.db
    .query("modulePreferences")
    .withIndex("by_workspaceId_and_userId", (q) =>
      q.eq("workspaceId", workspaceId).eq("userId", userId),
    )
    .unique();
}

async function caller(ctx: QueryCtx) {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) throw membershipError("NOT_SIGNED_IN");
  const resolved = await resolveIdentity(ctx, identity);
  if (!resolved.role) throw membershipError("NOT_A_MEMBER");
  return resolved;
}

/** A seatless admin has no settings. A seated member gets null until they choose. */
export const get = query({
  args: {},
  returns: v.union(v.literal("no_seat"), v.null(), modulePreferencesValidator),
  handler: async (ctx) => {
    const { workspaceId, userId, membershipId } = await caller(ctx);
    if (!membershipId || !workspaceId) return "no_seat" as const;
    const row = await findRow(ctx, workspaceId, userId);
    return row ? { orders: row.orders, requests: row.requests } : null;
  },
});

/** Idempotent: saving the stored choice again writes nothing. */
export const save = existingSeatMutation({
  args: { ...modulePreferencesValidator.fields, expectedWorkspaceId: v.id("workspaces") },
  returns: v.null(),
  handler: async (ctx, { orders, requests, expectedWorkspaceId }) => {
    const { workspaceId, userId, membershipId } = await caller(ctx);
    if (!membershipId || !workspaceId) throw membershipError("NOT_A_MEMBER");
    if (workspaceId !== expectedWorkspaceId) {
      throw appError("WORKSPACE_CHANGED", "Your workspace changed. Open Settings and try again.");
    }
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
