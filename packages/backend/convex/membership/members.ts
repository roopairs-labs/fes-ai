import { v } from "convex/values";

import type { Doc } from "../_generated/dataModel";
import { internalMutation, mutation, query, type MutationCtx } from "../_generated/server";
import {
  appError,
  ensureOwnerSeat,
  isPlatformAdminUserId,
  membershipError,
  requireMember,
  roleAtLeast,
  type MemberContext,
} from "./guard";
import { deactivateTeamMembershipsFor } from "../sharing/teams";
import { roleValidator } from "./validators";

/* Workspace roster. Owners can change anything; admins manage members and
   admins but never touch owners; a workspace always keeps one owner. */

/* Active owners, capped at 2: callers only ask whether this is the last
   one. Reads active owner seats directly, so removed rows can't hide an
   owner behind a read limit. */
async function activeOwnerCount(ctx: MutationCtx, membership: Doc<"memberships">) {
  const rows = await ctx.db
    .query("memberships")
    .withIndex("by_workspace_status_role", (q) =>
      q.eq("workspaceId", membership.workspaceId).eq("status", "active").eq("role", "owner"),
    )
    .take(2);
  return rows.length;
}

// A link issued before removal or a downgrade must not restore the old role.
async function revokeOutstanding(ctx: MutationCtx, target: Doc<"memberships">) {
  const now = Date.now();
  const identity = await ctx.db.query("clerkUsers")
    .withIndex("by_subject", (q) => q.eq("subject", target.userId)).first();
  const emails = new Set([target.email]);
  if (identity?.primaryEmailVerified && identity.primaryEmail) emails.add(identity.primaryEmail);
  for (const email of emails) {
    const open = ctx.db.query("invites").withIndex("by_open_grant", (q) =>
      q.eq("workspaceId", target.workspaceId).eq("email", email)
        .eq("acceptedAt", undefined).eq("revokedAt", undefined).gt("expiresAt", now),
    );
    for await (const invite of open) await ctx.db.patch(invite._id, { revokedAt: now });
  }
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
    if (!roleAtLeast(role, target.role)) await revokeOutstanding(ctx, target);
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
    await revokeOutstanding(ctx, target);
    // Team grants end with the seat, so rejoining later starts with none.
    await deactivateTeamMembershipsFor(ctx, {
      workspaceId: target.workspaceId,
      userId: target.userId,
      removedBy: actor.userId,
    });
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
