import { v } from "convex/values";

import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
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

type Choice = { orders: boolean; requests: boolean };

async function saveChoice(
  ctx: MutationCtx,
  workspaceId: Id<"workspaces">,
  userId: string,
  row: Doc<"modulePreferences"> | null,
  { orders, requests }: Choice,
) {
  if (!row) {
    await ctx.db.insert("modulePreferences", { workspaceId, userId, orders, requests, updatedAt: Date.now() });
  } else if (row.orders !== orders || row.requests !== requests) {
    await ctx.db.patch(row._id, { orders, requests, updatedAt: Date.now() });
  }
  return null;
}

async function editTarget(ctx: MutationCtx, expectedWorkspaceId: Id<"workspaces">, expectedUserId?: string) {
  const { workspaceId, userId, membershipId } = await caller(ctx);
  if (!membershipId || !workspaceId) throw membershipError("NOT_A_MEMBER");
  if (expectedUserId !== undefined && expectedUserId !== userId) {
    throw appError("ACCOUNT_CHANGED", "Your account changed. Open Settings and try again.");
  }
  if (workspaceId !== expectedWorkspaceId) {
    throw appError("WORKSPACE_CHANGED", "Your workspace changed. Open Settings and try again.");
  }
  return { workspaceId, userId, row: await findRow(ctx, workspaceId, userId) };
}

/** Previous tabs send the pair. Keep that contract until they have all refreshed. */
export const save = existingSeatMutation({
  args: { ...modulePreferencesValidator.fields, expectedWorkspaceId: v.id("workspaces") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { workspaceId, userId, row } = await editTarget(ctx, args.expectedWorkspaceId);
    return await saveChoice(ctx, workspaceId, userId, row, args);
  },
});

/** Setup chooses once. Settings edits a single switch against the latest saved row. */
export const change = existingSeatMutation({
  args: {
    expectedWorkspaceId: v.id("workspaces"),
    expectedUserId: v.string(),
    change: v.union(
      v.object({ kind: v.literal("setup"), ...modulePreferencesValidator.fields }),
      v.object({ kind: v.literal("toggle"), module: v.union(v.literal("orders"), v.literal("requests")), visible: v.boolean() }),
    ),
  },
  returns: v.null(),
  handler: async (ctx, { expectedWorkspaceId, expectedUserId, change }) => {
    const { workspaceId, userId, row } = await editTarget(ctx, expectedWorkspaceId, expectedUserId);
    if (change.kind === "setup") {
      if (row && (change.orders !== row.orders || change.requests !== row.requests)) {
        throw appError("ALREADY_CONFIGURED", "Your sidebar was already set up. Change it in Settings.");
      }
      return await saveChoice(ctx, workspaceId, userId, row, change);
    }
    const next = { orders: row?.orders ?? true, requests: row?.requests ?? true };
    next[change.module] = change.visible;
    return await saveChoice(ctx, workspaceId, userId, row, next);
  },
});
