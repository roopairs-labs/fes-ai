import { v } from "convex/values";

import type { Doc, Id } from "../_generated/dataModel";
import { mutation, query, type MutationCtx, type QueryCtx } from "../_generated/server";
import { plainLine } from "../listingText";
import { appError, isAccountDeleted, requirePlatformAdmin } from "./guard";
import {
  cancelInvite,
  currentStatus,
  inviteRow,
  inviteRowFields,
  linkFor,
  sendAgain,
} from "./invites";
import { inviteAnswering, invitesAnswering, isWaiting, withdrawAnswers } from "./requestInvites";

/* What follows when our staff approve an access request (access.ts). The
   person gets an ordinary invite that only the account that asked can use, and
   takes their seat by accepting it. Until then the request is "invited", and
   our staff can send the invite again, copy its link or take it back. Nobody
   else could for a new company: it has no members yet. */

/** More than this many people waiting to join is far past a private beta. */
const MAX_LISTED = 200;

/** Whether the account that asked was deleted, so nobody could use an invite. */
export async function askerIsGone(
  ctx: QueryCtx | MutationCtx,
  { userId }: Doc<"accessRequests">,
): Promise<boolean> {
  return userId !== undefined && (await isAccountDeleted(ctx, userId));
}

/** Whether someone approved can still join with their invite. It ran out, was
 *  withdrawn, or went to an address they have changed since if they can't. */
export async function canStillJoin(
  ctx: QueryCtx | MutationCtx,
  request: Doc<"accessRequests">,
  email: string | null,
): Promise<boolean> {
  const invite = await inviteAnswering(ctx, request._id);
  return invite?.email === email && (await currentStatus(ctx, invite)) === "valid";
}

/** Puts an approved request back among the ones waiting for our staff. */
export async function reopen(ctx: MutationCtx, request: Doc<"accessRequests">): Promise<void> {
  await withdrawAnswers(ctx, request._id);
  await ctx.db.patch(request._id, {
    status: "pending",
    decidedBy: undefined,
    decidedAt: undefined,
  });
}

/** The workspace an earlier approval of this request made, while nobody has joined
 *  it. Once someone else is invited there, another name means another company. */
async function unusedWorkspace(ctx: MutationCtx, request: Doc<"accessRequests">, name: string) {
  const invites = await invitesAnswering(ctx, request._id);
  // Approving into a workspace that was already there never makes an owner.
  const invite = invites.find(({ role }) => role === "owner");
  if (!invite) return null;
  const joined = await ctx.db
    .query("memberships")
    .withIndex("by_workspace", (q) => q.eq("workspaceId", invite.workspaceId))
    .first();
  const workspace = joined ? null : await ctx.db.get(invite.workspaceId);
  if (!workspace || workspace.name === name) return workspace;
  // Their own were withdrawn when the request was reopened. One that ran out
  // counts too, because our staff can still send it again.
  const someoneElse = await ctx.db
    .query("invites")
    .withIndex("by_workspaceId_and_acceptedAt_and_revokedAt_and_expiresAt", (q) =>
      q.eq("workspaceId", workspace._id).eq("acceptedAt", undefined).eq("revokedAt", undefined),
    )
    .first();
  return someoneElse ? null : workspace;
}

/** A workspace of their own for the person who asked. Approving someone again
 *  gives them the one they never got to join. */
export async function workspaceFor(
  ctx: MutationCtx,
  request: Doc<"accessRequests">,
  { name, approvedBy }: { name: string; approvedBy: string },
): Promise<Id<"workspaces">> {
  const unused = await unusedWorkspace(ctx, request, name);
  if (!unused) {
    return await ctx.db.insert("workspaces", {
      name,
      ownerUserId: request.userId ?? approvedBy,
      createdAt: Date.now(),
      kind: request.workspaceKind ?? "company",
    });
  }
  if (unused.name !== name) await ctx.db.patch(unused._id, { name, updatedAt: Date.now() });
  return unused._id;
}

/** Everyone our staff approved who hasn't joined yet, last sent first. */
export const list = query({
  args: {},
  returns: v.array(
    v.object({
      ...inviteRowFields,
      requestId: v.id("accessRequests"),
      name: v.string(),
      workspaceName: v.string(),
    }),
  ),
  handler: async (ctx) => {
    await requirePlatformAdmin(ctx);
    const now = Date.now();
    const requests = await ctx.db
      .query("accessRequests")
      .withIndex("by_status", (q) => q.eq("status", "invited"))
      .order("desc")
      .take(MAX_LISTED);
    const rows = await Promise.all(
      requests.map(async (request) => {
        if (await askerIsGone(ctx, request)) return null;
        const invite = await inviteAnswering(ctx, request._id);
        // Used, or someone in that workspace cancelled it or sent it as their own.
        if (!invite || !isWaiting(invite)) return null;
        const workspace = await ctx.db.get(invite.workspaceId);
        return {
          ...(await inviteRow(ctx, invite, now)),
          requestId: request._id,
          name: plainLine(request.name),
          workspaceName: plainLine(workspace?.name ?? ""),
        };
      }),
    );
    return rows.filter((row) => row !== null).sort((a, b) => b.sentAt - a.sentAt);
  },
});

/** An approved request and the invite nobody has used yet. Callers check who is asking. */
async function loadInvited(ctx: MutationCtx, requestId: Id<"accessRequests">) {
  const request = await ctx.db.get(requestId);
  const invite = request && (await inviteAnswering(ctx, requestId));
  if (!invite) throw appError("NOT_FOUND", "That invite no longer exists.");
  if (request.status === "approved") throw appError("INVITE_USED", "They already joined.");
  if (request.status !== "invited" || invite.revokedAt) {
    throw appError("INVITE_REVOKED", "That invite was cancelled.");
  }
  return { request, invite };
}

export const resend = mutation({
  args: { requestId: v.id("accessRequests") },
  returns: v.null(),
  handler: async (ctx, { requestId }) => {
    const { userId } = await requirePlatformAdmin(ctx);
    const { invite } = await loadInvited(ctx, requestId);
    await sendAgain(ctx, invite, { invitedBy: userId, accessRequestId: requestId });
    return null;
  },
});

export const copyLink = mutation({
  args: { requestId: v.id("accessRequests") },
  returns: v.object({ inviteUrl: v.string() }),
  handler: async (ctx, { requestId }) => {
    await requirePlatformAdmin(ctx);
    const { invite } = await loadInvited(ctx, requestId);
    return { inviteUrl: await linkFor(ctx, invite) };
  },
});

/** Takes an approval back before the person has joined. Their request waits
 *  for an answer again. */
export const cancel = mutation({
  args: { requestId: v.id("accessRequests") },
  returns: v.null(),
  handler: async (ctx, { requestId }) => {
    const { userId } = await requirePlatformAdmin(ctx);
    const { request, invite } = await loadInvited(ctx, requestId);
    await cancelInvite(ctx, invite, userId);
    await reopen(ctx, request);
    return null;
  },
});
