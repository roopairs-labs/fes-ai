import { v } from "convex/values";

import { internalMutation, type MutationCtx } from "../_generated/server";
import { recordWorkspaceEvent } from "../workspaceEvents/record";
import { activeMembershipFor, appError, isAccountDeleted } from "./guard";
import { endSeat, hasOwner } from "./members";

/* What a deleted Clerk account changes in a workspace. The seat ends the way
   it does when a member is removed, and nothing the person made is erased.

   Clerk tells us afterwards, so an only owner can't be asked to hand over
   first, the way members.ts asks someone who leaves. Nobody is promoted in
   their place either: the log says workspace_without_owner, and a person on
   our side picks the new owner with appointOwner. */

/** Ends the seat of a deleted account, if it had one. */
export async function onClerkAccountDeleted(ctx: MutationCtx, subject: string): Promise<void> {
  const seat = await activeMembershipFor(ctx, subject);
  if (!seat) return;
  await endSeat(ctx, seat, subject);
  await recordWorkspaceEvent(ctx, { workspaceId: seat.workspaceId }, { kind: "member_removed", userId: subject, role: seat.role });
  if (seat.role === "owner" && !(await hasOwner(ctx, seat.workspaceId))) {
    console.error("workspace_without_owner", { workspaceId: seat.workspaceId });
  }
}

/**
 * Makes a member the owner of a workspace whose owners have all deleted their
 * accounts. Refuses while an owner is left, who can do it on the Team page.
 *
 * If the next owner has no seat yet, have them ask for access and approve them
 * into this workspace first. An invite from the old owner no longer works.
 *
 *   npx convex run --prod membership/accountEvents:appointOwner '{"membershipId": "<id>"}'
 */
export const appointOwner = internalMutation({
  args: { membershipId: v.id("memberships") },
  returns: v.null(),
  handler: async (ctx, { membershipId }) => {
    const seat = await ctx.db.get(membershipId);
    if (!seat || seat.status !== "active" || (await isAccountDeleted(ctx, seat.userId))) {
      throw appError("NOT_FOUND", "Pick someone with an active seat and an account.");
    }
    if (await hasOwner(ctx, seat.workspaceId)) {
      throw appError("HAS_OWNER", "This workspace has an owner, who can make someone else one too.");
    }
    await ctx.db.patch(membershipId, { role: "owner", updatedAt: Date.now() });
    await recordWorkspaceEvent(ctx, { workspaceId: seat.workspaceId }, {
      kind: "role_changed", userId: seat.userId, from: seat.role, to: "owner",
    });
    return null;
  },
});
