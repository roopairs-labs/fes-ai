import { v } from "convex/values";

import type { Doc } from "../_generated/dataModel";
import { internalMutation, mutation, query, type MutationCtx } from "../_generated/server";
import {
  appError,
  ensureOwnerSeat,
  isPlatformAdminUserId,
  membershipError,
  requireMember,
  type MemberContext,
} from "./guard";
import { roleValidator } from "./validators";

/* Workspace roster. Owners can change anything; admins manage members and
   admins but never touch owners; a workspace always keeps one owner. */

async function activeOwnerCount(ctx: MutationCtx, membership: Doc<"memberships">) {
  const rows = await ctx.db
    .query("memberships")
    .withIndex("by_workspace", (q) => q.eq("workspaceId", membership.workspaceId))
    .take(1000);
  return rows.filter((row) => row.status === "active" && row.role === "owner").length;
}

async function loadTarget(
  ctx: MutationCtx,
  actor: MemberContext,
  membershipId: Doc<"memberships">["_id"],
): Promise<Doc<"memberships">> {
  const target = await ctx.db.get(membershipId);
  if (!target || target.workspaceId !== actor.workspaceId || target.status !== "active") {
    throw appError("NOT_FOUND", "That person is not in your workspace.");
  }
  return target;
}

export const list = query({
  args: {},
  handler: async (ctx) => {
    const member = await requireMember(ctx);
    const rows = await ctx.db
      .query("memberships")
      .withIndex("by_workspace", (q) => q.eq("workspaceId", member.workspaceId))
      .take(1000);
    return rows
      .filter((row) => row.status === "active")
      .map((row) => ({
        membershipId: row._id,
        userId: row.userId,
        email: row.email,
        name: row.name ?? null,
        role: row.role,
        createdAt: row.createdAt,
        isYou: row.userId === member.userId,
      }));
  },
});

export const setRole = mutation({
  args: { membershipId: v.id("memberships"), role: roleValidator },
  handler: async (ctx, { membershipId, role }) => {
    const actor = await requireMember(ctx, { minRole: "admin" });
    const target = await loadTarget(ctx, actor, membershipId);
    if (actor.role !== "owner" && (target.role === "owner" || role === "owner")) {
      throw membershipError("FORBIDDEN");
    }
    if (target.role === role) return null;
    if (target.role === "owner" && (await activeOwnerCount(ctx, target)) <= 1) {
      throw appError("LAST_OWNER", "A workspace needs at least one owner.");
    }
    await ctx.db.patch(membershipId, { role, updatedAt: Date.now() });
    return null;
  },
});

export const remove = mutation({
  args: { membershipId: v.id("memberships") },
  handler: async (ctx, { membershipId }) => {
    const actor = await requireMember(ctx);
    const target = await loadTarget(ctx, actor, membershipId);
    const self = target.userId === actor.userId;
    if (!self) {
      if (actor.role === "member") throw membershipError("FORBIDDEN");
      if (actor.role !== "owner" && target.role === "owner") {
        throw membershipError("FORBIDDEN");
      }
    }
    if (target.role === "owner" && (await activeOwnerCount(ctx, target)) <= 1) {
      throw appError("LAST_OWNER", "A workspace needs at least one owner.");
    }
    await ctx.db.patch(membershipId, { status: "removed", updatedAt: Date.now() });
    return null;
  },
});

/**
 * Seats a platform admin (a FES_PLATFORM_ADMIN_USER_IDS user) as owner of the
 * platform workspace, creating it if needed. Idempotent. Platform admins
 * also get this lazily on their first signed-in mutation.
 */
export const bootstrapOwner = internalMutation({
  args: { userId: v.string(), email: v.string(), name: v.optional(v.string()) },
  handler: async (ctx, { email, userId, name }) => {
    if (!isPlatformAdminUserId(userId)) throw membershipError("FORBIDDEN");
    const membership = await ensureOwnerSeat(ctx, { email, userId, name });
    return { workspaceId: membership.workspaceId, membershipId: membership._id };
  },
});
