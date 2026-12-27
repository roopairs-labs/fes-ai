import { v } from "convex/values";

import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { appError, existingSeatMutation, membershipError, query, resolveIdentity } from "./membership/guard";
import { modulePreferencesValidator } from "./modulePreferences/tables";
import { MODULE_KEYS, savedModules, type ModuleFlags } from "./workspaceModules/registry";
import { moduleNameValidator } from "./workspaceModules/tables";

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
    return row && savedModules(row);
  },
});

const differs = (a: ModuleFlags, b: ModuleFlags) => MODULE_KEYS.some((module) => a[module] !== b[module]);

/** Saves what `choice` names. The rest stays as it was saved, or on. */
async function saveChoice(
  ctx: MutationCtx,
  workspaceId: Id<"workspaces">,
  userId: string,
  row: Doc<"modulePreferences"> | null,
  choice: Partial<ModuleFlags>,
) {
  const visible = savedModules({ ...row, ...choice });
  if (!row) {
    await ctx.db.insert("modulePreferences", { workspaceId, userId, ...visible, updatedAt: Date.now() });
  } else if (differs(savedModules(row), visible)) {
    await ctx.db.patch(row._id, { ...visible, updatedAt: Date.now() });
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
      v.object({ kind: v.literal("toggle"), module: moduleNameValidator, visible: v.boolean() }),
    ),
  },
  returns: v.null(),
  handler: async (ctx, { expectedWorkspaceId, expectedUserId, change }) => {
    const { workspaceId, userId, row } = await editTarget(ctx, expectedWorkspaceId, expectedUserId);
    if (change.kind === "setup") {
      if (row && differs(savedModules(row), savedModules({ ...row, ...change }))) {
        throw appError("ALREADY_CONFIGURED", "Your menu was already set up. Change it in Settings.");
      }
      return await saveChoice(ctx, workspaceId, userId, row, change);
    }
    return await saveChoice(ctx, workspaceId, userId, row, { [change.module]: change.visible });
  },
});
