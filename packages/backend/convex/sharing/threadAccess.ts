import type { Doc } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { activeMembershipFor } from "../membership/guard";
import { closedToOwner } from "./chatCompany";
import { isTeamMember } from "./teams";

/* The one thread access decision (docs/fes/workspaces-sharing-onboarding.md,
   section 4). Every place that asks "may this person use this chat?" calls
   decideThreadAccess instead of comparing thread.userId by hand.

   Slice 1 behavior is exactly today's: the owner may do everything and
   nobody else may do anything. The audience rules below run only when
   FES_THREAD_AUDIENCES is exactly "on", and even then the only grant built
   so far is read access to a Workspace-audience chat for an active member of
   that same workspace, and to a Team-audience chat for an active member of
   that team (sharing/teams.ts). Admin read is not here on purpose: it is a separate,
   audited path (ADMIN_READ_SHIPPED). Share links (threads:getSharedThread)
   are a separate mechanism and do not go through this function. */

type DbCtx = QueryCtx | MutationCtx;

export type ThreadCapability = "read" | "post" | "manage";

export type ThreadAccessVia = "owner" | "workspace" | "team";

export type ThreadDenyReason =
  | "not_found"
  | "not_owner"
  | "flag_off"
  | "personal"
  | "not_shareable"
  | "cross_workspace"
  | "not_granted";

export type ThreadAccessDecision =
  | { allowed: true; via: ThreadAccessVia }
  | { allowed: false; reason: ThreadDenyReason };

/** Audience grants are off unless the deployment sets exactly "on". */
export function threadAudiencesEnabled(): boolean {
  return process.env.FES_THREAD_AUDIENCES === "on";
}

/* Admin read of private workspace chats stays disabled until the
   announcement in the design doc (section 6) ships and David approves.
   A code constant, not an env flag, so turning it on takes a reviewed
   commit. */
export const ADMIN_READ_SHIPPED = false;

export type ThreadAudience = "private" | "selected" | "team" | "workspace";

/** Whether its owner deleted this chat and could still take that back
 *  (threadDeletion.ts). decideThreadAccess still allows its owner, whose reply
 *  may be running, so whatever opens the chat or adds to it asks this too. */
export const isBeingDeleted = (thread: Pick<Doc<"threads">, "deletedAt">) =>
  thread.deletedAt !== undefined;

/** An absent audience is private: every chat written before the field existed. */
export function audienceOf(thread: Doc<"threads">): ThreadAudience {
  return thread.audience ?? "private";
}

export async function decideThreadAccess(
  ctx: DbCtx,
  thread: Doc<"threads"> | null,
  userId: string,
  capability: ThreadCapability,
): Promise<ThreadAccessDecision> {
  if (!thread) return { allowed: false, reason: "not_found" };
  if (thread.userId === userId) {
    // Off by default: a company chat its owner no longer has a seat for.
    if (await closedToOwner(ctx, thread, userId)) return { allowed: false, reason: "cross_workspace" };
    return { allowed: true, via: "owner" };
  }
  // Rename, delete, share, lock, audience, rollback: owner only.
  if (capability === "manage") return { allowed: false, reason: "not_owner" };
  if (!threadAudiencesEnabled()) return { allowed: false, reason: "flag_off" };
  // Personal chats (every chat from before workspaces) are never shared
  // through an audience.
  if (!thread.workspaceId) return { allowed: false, reason: "personal" };
  if (thread.lock || thread.incognito || isBeingDeleted(thread)) {
    return { allowed: false, reason: "not_shareable" };
  }

  // No silent cross-workspace access, platform admins included: the caller's
  // active seat must be in the chat's workspace.
  const seat = await activeMembershipFor(ctx, userId);
  if (!seat || seat.workspaceId !== thread.workspaceId) {
    return { allowed: false, reason: "cross_workspace" };
  }

  // Posting by audience waits on the roles decision (design doc, section 10).
  if (capability !== "read") return { allowed: false, reason: "not_granted" };
  const audience = audienceOf(thread);
  if (audience === "workspace") return { allowed: true, via: "workspace" };
  if (audience === "team" && thread.teamId) {
    const team = await ctx.db.get(thread.teamId);
    if (team && team.workspaceId === thread.workspaceId && (await isTeamMember(ctx, { teamId: thread.teamId, userId }))) {
      return { allowed: true, via: "team" };
    }
  }
  return { allowed: false, reason: "not_granted" };
}

export async function canUseThread(
  ctx: DbCtx,
  thread: Doc<"threads"> | null,
  userId: string,
  capability: ThreadCapability,
): Promise<boolean> {
  return (await decideThreadAccess(ctx, thread, userId, capability)).allowed;
}
