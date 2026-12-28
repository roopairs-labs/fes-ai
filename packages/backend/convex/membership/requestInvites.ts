import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";

/* Open access requests and the invites that answer them. In a file of its own
   because guard.ts needs it as well, and invites.ts imports guard.ts. */

type ReadCtx = { db: QueryCtx["db"] };

/** Waiting for our staff to answer, or for the person to use their invite. */
export const isOpen = ({ status }: Doc<"accessRequests">) => status === "pending" || status === "invited";

/** Nobody has used or withdrawn it. */
export const isWaiting = (invite: Doc<"invites">) => !invite.acceptedAt && !invite.revokedAt;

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
