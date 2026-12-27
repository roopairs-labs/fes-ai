import { v } from "convex/values";

import { internal } from "../_generated/api";
import { internalMutation, type MutationCtx } from "../_generated/server";
import { isAccountDeleted } from "./emailVerification";
import { activeMembershipFor, appError } from "./guard";
import { endSeat, hasOwner } from "./members";

/* What a deleted Clerk account changes in a workspace. The seat ends the way
   it does when a member is removed, and nothing the person made is erased.

   Clerk tells us afterwards, so an only owner can't be asked to hand over
   first, the way members.ts asks someone who leaves. Nobody is promoted in
   their place either: the log says workspace_without_owner, and a person on
   our side picks the new owner with appointOwner. */

/** Ends the seat of a deleted account. False when it had none. */
export async function onClerkAccountDeleted(ctx: MutationCtx, subject: string): Promise<boolean> {
  const seat = await activeMembershipFor(ctx, subject);
  if (!seat) return false;
  await endSeat(ctx, seat, subject);
  if (seat.role === "owner" && !(await hasOwner(ctx, seat.workspaceId))) {
    console.error("workspace_without_owner", { workspaceId: seat.workspaceId });
  }
  return true;
}

/**
 * Makes a member the owner of a workspace whose owners have all deleted their
 * accounts. Refuses while an owner is left, who can do it on the Team page.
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
    return null;
  },
});

const BATCH = 100;

/**
 * Ends the seats of accounts deleted before a deletion did that by itself.
 * Clerk won't tell us about those again, so run it once after that deploy:
 *
 *   npx convex run --prod membership/accountEvents:endDeletedSeats
 *
 * Accounts without a seat are skipped, so a second run is harmless. Past 100
 * accounts it schedules the next batch itself.
 */
export const endDeletedSeats = internalMutation({
  args: { cursor: v.optional(v.union(v.string(), v.null())) },
  returns: v.object({ ended: v.number(), done: v.boolean() }),
  handler: async (ctx, { cursor }) => {
    const page = await ctx.db.query("clerkUsers").paginate({ cursor: cursor ?? null, numItems: BATCH });
    let ended = 0;
    for (const account of page.page) {
      if (account.deleted && (await onClerkAccountDeleted(ctx, account.subject))) ended += 1;
    }
    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.membership.accountEvents.endDeletedSeats, {
        cursor: page.continueCursor,
      });
    }
    return { ended, done: page.isDone };
  },
});
