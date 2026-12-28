import { v, type Infer } from "convex/values";

import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { internalAction, internalMutation, type MutationCtx } from "../_generated/server";
import { recordWorkspaceEvent } from "../workspaceEvents/record";
import { activeMembershipFor, appError, displayEmailFor, isAccountDeleted, isPlatformAdminUserId } from "./guard";
import { endSeat, hasOwner } from "./members";
import { roleValidator } from "./validators";

/* What a deleted Clerk account changes in a workspace. The seat ends the way
   it does when a member is removed, and nothing the person made is erased.

   Clerk tells us afterwards, so an only owner can't be asked to hand over
   first, the way members.ts asks someone who leaves. Nobody is promoted in
   their place either: if others are left, the log says workspace_without_owner,
   and a person on our side picks the new owner with appointOwner. */

/** Ends the seat, and the workspace's log says so without naming a member. */
async function endDeletedSeat(ctx: MutationCtx, seat: Doc<"memberships">): Promise<void> {
  const { workspaceId, userId, role } = seat;
  await endSeat(ctx, seat, userId, { accountDeleted: true });
  await recordWorkspaceEvent(ctx, { workspaceId }, { kind: "member_removed", userId, role });
}

/** Ends the seat of a deleted account, if it had one. */
export async function onClerkAccountDeleted(ctx: MutationCtx, subject: string): Promise<void> {
  const seat = await activeMembershipFor(ctx, subject);
  if (!seat) return;
  await endDeletedSeat(ctx, seat);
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

/**
 * Ends the seats of accounts deleted before a deletion did that by itself.
 * Clerk won't tell us about those again, so someone runs this by hand. A dry
 * run gives the same answer and changes nothing:
 *
 *   npx convex run --deployment <name> membership/accountEvents:endDeletedSeats '{"dryRun": true}'
 *   npx convex run --deployment <name> membership/accountEvents:endDeletedSeats
 *
 * Give production's full name. In a checkout linked to a local database, --prod
 * runs against that one without saying so.
 *
 * If people are left without an owner, the last owner's seat stays for now and
 * the answer lists the workspace. Appoint an owner in each and run this again.
 *
 * If nobody is left, that seat ends too and the workspace isn't listed. Should
 * its owner come back with a new account, approve them into it and then appoint
 * them, because being let in only makes someone an admin or a member.
 *
 * It can't find an account whose deletion never reached us. Clerk's dashboard
 * can send that message again, but only for 7 days.
 */
export const endDeletedSeats = internalAction({
  args: { dryRun: v.optional(v.boolean()) },
  returns: v.object({ ended: v.number(), withoutOwner: v.array(v.id("workspaces")) }),
  handler: async (ctx, { dryRun = false }) => {
    let ended = 0;
    const withoutOwner = new Set<Id<"workspaces">>();
    let cursor: string | null = null;
    do {
      const batch: DeletedSeatsBatch = await ctx.runMutation(
        internal.membership.accountEvents.endDeletedSeatsBatch,
        { cursor, dryRun },
      );
      ended += batch.ended;
      for (const workspaceId of batch.withoutOwner) withoutOwner.add(workspaceId);
      cursor = batch.next;
    } while (cursor !== null);
    return { ended, withoutOwner: [...withoutOwner] };
  },
});

const deletedSeatsBatch = v.object({
  ended: v.number(),
  withoutOwner: v.array(v.id("workspaces")),
  next: v.union(v.string(), v.null()),
});
type DeletedSeatsBatch = Infer<typeof deletedSeatsBatch>;

/** One transaction's worth of endDeletedSeats: the next 100 accounts. */
export const endDeletedSeatsBatch = internalMutation({
  args: { cursor: v.union(v.string(), v.null()), dryRun: v.boolean() },
  returns: deletedSeatsBatch,
  handler: async (ctx, { cursor, dryRun }) => {
    const accounts = await ctx.db.query("clerkUsers").paginate({ cursor, numItems: 100 });
    let ended = 0;
    const withoutOwner: Id<"workspaces">[] = [];
    for (const account of accounts.page) {
      const seat = (await isAccountDeleted(ctx, account.subject)) ? await activeMembershipFor(ctx, account.subject) : null;
      if (!seat) continue;
      if (
        seat.role === "owner" &&
        !(await hasOwner(ctx, seat.workspaceId)) &&
        (await someoneIsLeft(ctx, seat.workspaceId))
      ) {
        withoutOwner.push(seat.workspaceId);
        continue;
      }
      if (!dryRun) await endDeletedSeat(ctx, seat);
      ended += 1;
    }
    return { ended, withoutOwner, next: accounts.isDone ? null : accounts.continueCursor };
  },
});
