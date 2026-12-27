import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";

/* The invites that answer access requests. In a file of its own because
   guard.ts needs it as well, and invites.ts imports guard.ts. */

type ReadCtx = { db: QueryCtx["db"] };

const isWaiting = (invite: Doc<"invites">) => !invite.acceptedAt && !invite.revokedAt;

/** Every invite a request was answered with, latest first. */
export async function invitesAnswering(
  ctx: ReadCtx,
  requestId: Id<"accessRequests">,
): Promise<Doc<"invites">[]> {
  return await ctx.db
    .query("invites")
    .withIndex("by_accessRequestId", (q) => q.eq("accessRequestId", requestId))
    .order("desc")
    .take(20);
}

/** The one that counts: not used or withdrawn, else the latest. */
export async function inviteAnswering(
  ctx: ReadCtx,
  requestId: Id<"accessRequests">,
): Promise<Doc<"invites"> | null> {
  const invites = await invitesAnswering(ctx, requestId);
  return invites.find(isWaiting) ?? invites[0] ?? null;
}

/** Withdraws the ones nobody has used. */
export async function withdrawAnswers(
  ctx: MutationCtx,
  requestId: Id<"accessRequests">,
): Promise<void> {
  const now = Date.now();
  for (const invite of await invitesAnswering(ctx, requestId)) {
    if (isWaiting(invite)) await ctx.db.patch(invite._id, { revokedAt: now });
  }
}

/**
 * Whether this account may use the invite. One that answers an access request
 * is for the account that asked. Someone else may have its address by now.
 */
export async function isFor(
  ctx: ReadCtx,
  invite: Doc<"invites">,
  userId: string,
): Promise<boolean> {
  if (!invite.accessRequestId) return true;
  const request = await ctx.db.get(invite.accessRequestId);
  return request !== null && (!request.userId || request.userId === userId);
}
