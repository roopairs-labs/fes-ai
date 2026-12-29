import { v } from "convex/values";

import type { Doc, Id } from "../_generated/dataModel";
import { internalMutation, mutation, query, type MutationCtx, type QueryCtx } from "../_generated/server";
import {
  appError,
  displayEmailFor,
  ensureOwnerSeat,
  isAccountDeleted,
  isPlatformAdminUserId,
  membershipError,
  mirroredName,
  requireMember,
  roleAtLeast,
  type MemberContext,
  type Role,
} from "./guard";
import { endPlans } from "../aiPlans/end";
import { endKeys } from "../modelKeys/end";
import { endConnections } from "../connectors/seatEnd";
import { deactivateTeamMembershipsFor } from "../sharing/teams";
import { recordWorkspaceEvent } from "../workspaceEvents/record";
import { sentAtOf, withdrawInvitesTo } from "./invites";
import { PERMISSIONS } from "./permissions";
import { roleValidator } from "./validators";

/* Workspace roster. Owners can change anything; admins manage members and
   admins but never touch owners; a workspace keeps an owner for as long as
   anyone is in it. The one exception is an only owner whose Clerk account is
   deleted (accountEvents.ts). */

/** Whether anyone has a seat there, not counting `except`, and an account to
 *  use it with. With a role, only people who hold it count. Reads active seats
 *  directly, so removed rows can't hide anyone behind a read limit. */
async function hasPeople(
  ctx: QueryCtx | MutationCtx,
  workspaceId: Id<"workspaces">,
  { role, except }: { role?: Role; except?: Id<"memberships"> },
): Promise<boolean> {
  const seats = ctx.db.query("memberships").withIndex("by_workspace_status_role", (q) => {
    const active = q.eq("workspaceId", workspaceId).eq("status", "active");
    return role ? active.eq("role", role) : active;
  });
  for await (const seat of seats) {
    if (seat._id !== except && !(await isAccountDeleted(ctx, seat.userId))) return true;
  }
  return false;
}

/** Whether the workspace has an owner who can run it, not counting `except`. */
export const hasOwner = (
  ctx: QueryCtx | MutationCtx,
  workspaceId: Id<"workspaces">,
  except?: Id<"memberships">,
) => hasPeople(ctx, workspaceId, { role: "owner", except });

// A link issued before removal or a downgrade must not restore the old role.
async function revokeOutstanding(
  ctx: MutationCtx,
  target: Doc<"memberships">,
  { accountDeleted = false } = {},
) {
  const now = Date.now();
  const identity = await ctx.db.query("clerkUsers")
    .withIndex("by_subject", (q) => q.eq("subject", target.userId)).first();
  const emails = new Set([target.email]);
  // A deleted account's row keeps its last address, but not that it was verified.
  if (identity?.primaryEmail && (identity.primaryEmailVerified || identity.deleted)) {
    emails.add(identity.primaryEmail);
  }
  for (const email of emails) {
    const open = ctx.db.query("invites").withIndex("by_open_grant", (q) =>
      q.eq("workspaceId", target.workspaceId).eq("email", email)
        .eq("acceptedAt", undefined).eq("revokedAt", undefined).gt("expiresAt", now),
    );
    for await (const invite of open) {
      // Sent after the account was deleted, so it's for whoever has the address now.
      if (accountDeleted && identity && sentAtOf(invite) > identity.eventAt) continue;
      await ctx.db.patch(invite._id, { revokedAt: now });
    }
  }
}

/** Ends a seat and what was granted with it, disconnects the person's apps and
 *  AI plans, and deletes their saved model keys. What they made stays. If it
 *  ends because their account was deleted, invites sent since then stay too. */
export async function endSeat(
  ctx: MutationCtx,
  seat: Doc<"memberships">,
  endedBy: string,
  options: { accountDeleted?: boolean } = {},
) {
  await revokeOutstanding(ctx, seat, options);
  // Team grants end with the seat, so rejoining later starts with none.
  await deactivateTeamMembershipsFor(ctx, {
    workspaceId: seat.workspaceId,
    userId: seat.userId,
    removedBy: endedBy,
  });
  await endConnections(ctx, seat.userId);
  await endPlans(ctx, seat.userId);
  await endKeys(ctx, seat.userId);
  await ctx.db.patch(seat._id, { status: "removed", updatedAt: Date.now() });
  if (await hasPeople(ctx, seat.workspaceId, {})) return;
  // We can hear late of a deleted account, and have let someone in by then.
  const account = options.accountDeleted
    ? await ctx.db.query("clerkUsers").withIndex("by_subject", (q) => q.eq("subject", seat.userId)).first()
    : null;
  await withdrawInvitesTo(ctx, seat.workspaceId, account?.eventAt ?? Date.now());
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

/**
 * Active seats the roster returns. Read straight off
 * by_workspace_status_role with status = "active", so removed seats, however
 * many a workspace has piled up, never take a place in the read.
 *
 * Past ROSTER_LIMIT active seats the index is role-first, so the capped set
 * is chosen by role (admins, then members, then owners, alphabetically by
 * role) before the chronological sort below; it is not the oldest
 * ROSTER_LIMIT seats. The caller's own seat is added either way. Fine at
 * today's sizes (prod has one membership); a workspace that nears the cap
 * needs a paged roster.
 */
export const ROSTER_LIMIT = 1000;

export const list = query({
  args: {},
  handler: async (ctx) => {
    const member = await requireMember(ctx, { minRole: PERMISSIONS.team.view });
    const rows = await ctx.db
      .query("memberships")
      .withIndex("by_workspace_status_role", (q) =>
        q.eq("workspaceId", member.workspaceId).eq("status", "active"),
      )
      .take(ROSTER_LIMIT);
    // The caller's own seat always lists, even past ROSTER_LIMIT seats.
    if (!rows.some((row) => row.userId === member.userId)) {
      const own = (
        await ctx.db
          .query("memberships")
          .withIndex("by_user_status", (q) =>
            q.eq("userId", member.userId).eq("status", "active"),
          )
          .take(10)
      ).find((row) => row.workspaceId === member.workspaceId);
      if (own) rows.push(own);
    }
    // Same order as before the index change: oldest seat first.
    rows.sort((a, b) => a._creationTime - b._creationTime);
    return await Promise.all(
      rows.map(async (row) => ({
        membershipId: row._id,
        userId: row.userId,
        // Their address and name today, not the ones the seat was created with.
        email: (await displayEmailFor(ctx, row.userId, row.email)) ?? "",
        name: (await mirroredName(ctx, row.userId)) ?? row.name ?? null,
        role: row.role,
        createdAt: row.createdAt,
        isYou: row.userId === member.userId,
      })),
    );
  },
});

export const setRole = mutation({
  args: { membershipId: v.id("memberships"), role: roleValidator },
  handler: async (ctx, { membershipId, role }) => {
    const actor = await requireMember(ctx, { minRole: PERMISSIONS.team.changeRole });
    const target = await loadTarget(ctx, actor, membershipId);
    if (
      (target.role === "owner" || role === "owner") &&
      !roleAtLeast(actor.role, PERMISSIONS.team.manageOwners)
    ) {
      throw membershipError("FORBIDDEN");
    }
    if (target.role === role) return null;
    if (target.role === "owner" && !(await hasOwner(ctx, target.workspaceId, target._id))) {
      throw appError("LAST_OWNER", "A workspace needs at least one owner.");
    }
    if (!roleAtLeast(role, target.role)) await revokeOutstanding(ctx, target);
    await ctx.db.patch(membershipId, { role, updatedAt: Date.now() });
    await recordWorkspaceEvent(ctx, actor, {
      kind: "role_changed", userId: target.userId, from: target.role, to: role,
    });
    return null;
  },
});

export const remove = mutation({
  args: { membershipId: v.id("memberships") },
  handler: async (ctx, { membershipId }) => {
    const actor = await requireMember(ctx);
    const target = await loadTarget(ctx, actor, membershipId);
    const self = target.userId === actor.userId;
    const action = self ? "leave" : target.role === "owner" ? "manageOwners" : "remove";
    if (!roleAtLeast(actor.role, PERMISSIONS.team[action])) throw membershipError("FORBIDDEN");
    if (target.role === "owner" && !(await hasOwner(ctx, target.workspaceId, target._id))) {
      // Someone alone there has nobody to hand it to, so they may leave.
      const alone = self && !(await hasPeople(ctx, target.workspaceId, { except: target._id }));
      if (!alone) throw appError("LAST_OWNER", "A workspace needs at least one owner.");
    }
    await endSeat(ctx, target, actor.userId);
    await recordWorkspaceEvent(ctx, actor, {
      kind: self ? "member_left" : "member_removed", userId: target.userId, role: target.role,
    });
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
