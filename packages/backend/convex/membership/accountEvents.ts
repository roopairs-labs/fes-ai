import { v } from "convex/values";

import type { Id } from "../_generated/dataModel";
import { forgetAgreements } from "../aiPlans/agreements";
import { endPlans } from "../aiPlans/end";
import { endKeys, forgetKeyCounts } from "../modelKeys/end";
import { internalMutation, type MutationCtx } from "../_generated/server";
import { recordWorkspaceEvent } from "../workspaceEvents/record";
import { activeMembershipFor, appError, displayEmailFor, isAccountDeleted, isPlatformAdminUserId } from "./guard";
import { endSeat, hasOwner } from "./members";
import { isOpen, withdrawAnswers } from "./requestInvites";
import { roleValidator } from "./validators";

/* What a deleted Clerk account changes. A seat ends the way it does when a
   member is removed, a request for access closes, and nothing the person made
   is erased.

   Clerk tells us afterwards, so an only owner can't be asked to hand over
   first, the way members.ts asks someone who leaves. Nobody is promoted in
   their place either: if others are left, the log says workspace_without_owner,
   and a person on our side picks the new owner with appointOwner. */

/** Nobody is left to let in, so what they asked for closes, and an invite our
 *  staff answered with stops working. No name goes on the decision. */
async function closeRequests(ctx: MutationCtx, userId: string): Promise<void> {
  const requests = await ctx.db
    .query("accessRequests")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .order("desc")
    .take(20);
  for (const request of requests) {
    if (!isOpen(request)) continue;
    await withdrawAnswers(ctx, request._id);
    await ctx.db.patch(request._id, { status: "denied", decidedBy: undefined, decidedAt: Date.now() });
  }
}

/** Closes the requests of a deleted account, lets go of its AI plans, what it
 *  agreed to about them and its saved model keys, and ends its seat if it had
 *  one. */
export async function onClerkAccountDeleted(ctx: MutationCtx, subject: string): Promise<void> {
  await closeRequests(ctx, subject);
  await endPlans(ctx, subject);
  await forgetAgreements(ctx, subject);
  const seat = await activeMembershipFor(ctx, subject);
  if (seat) await endSeat(ctx, seat, subject, { accountDeleted: true });
  else await endKeys(ctx, subject);
  await forgetKeyCounts(ctx, subject);
  if (!seat) return;
  await recordWorkspaceEvent(ctx, { workspaceId: seat.workspaceId }, { kind: "member_removed", userId: subject, role: seat.role });
  if (
    seat.role === "owner" &&
    !(await hasOwner(ctx, seat.workspaceId)) &&
    (await someoneIsLeft(ctx, seat.workspaceId))
  ) {
    console.error("workspace_without_owner", { workspaceId: seat.workspaceId });
  }
}

/** Whether anyone with an account still has a seat in the workspace. */
async function someoneIsLeft(ctx: MutationCtx, workspaceId: Id<"workspaces">): Promise<boolean> {
  const seats = ctx.db
    .query("memberships")
    .withIndex("by_workspace_status_role", (q) => q.eq("workspaceId", workspaceId).eq("status", "active"));
  for await (const seat of seats) {
    if (!(await isAccountDeleted(ctx, seat.userId))) return true;
  }
  return false;
}

/**
 * Makes a member the owner of a workspace whose owners have all deleted their
 * accounts. Refuses while an owner is left, who can do it on the Team page.
 *
 * If the next owner has no seat yet, have them ask for access, approve them into
 * this workspace, and wait until they've accepted. An invite from the old owner
 * no longer works.
 *
 * In our own workspace it's only for platform admins, who own it. One without a
 * seat doesn't need it: they get theirs by using the app.
 *
 *   npx convex run --deployment <name> membership/accountEvents:appointOwner '{"membershipId": "<id>"}'
 *
 * Give production's full name. In a checkout linked to a local database, --prod
 * runs against that one without saying so.
 */
export const appointOwner = internalMutation({
  args: { membershipId: v.id("memberships") },
  returns: v.object({ workspace: v.string(), owner: v.string(), was: roleValidator }),
  handler: async (ctx, { membershipId }) => {
    const seat = await ctx.db.get(membershipId);
    if (!seat || seat.status !== "active" || (await isAccountDeleted(ctx, seat.userId))) {
      throw appError("NOT_FOUND", "Pick someone with an active seat and an account.");
    }
    if (await hasOwner(ctx, seat.workspaceId)) {
      throw appError("HAS_OWNER", "This workspace has an owner, who can make someone else one too.");
    }
    const workspace = await ctx.db.get(seat.workspaceId);
    if (workspace?.kind === "platform" && !isPlatformAdminUserId(seat.userId)) {
      throw appError(
        "PLATFORM_WORKSPACE",
        "Pick a platform admin: only they own this workspace. One without a seat gets it with the first thing they change in the app.",
      );
    }
    await ctx.db.patch(membershipId, { role: "owner", updatedAt: Date.now() });
    await recordWorkspaceEvent(ctx, { workspaceId: seat.workspaceId }, {
      kind: "role_changed", userId: seat.userId, from: seat.role, to: "owner",
    });
    return {
      workspace: workspace?.name ?? seat.workspaceId,
      owner: (await displayEmailFor(ctx, seat.userId, seat.email)) ?? seat.userId,
      was: seat.role,
    };
  },
});
