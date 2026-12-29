import { v } from "convex/values";

import type { Doc, Id } from "../_generated/dataModel";
import { internalMutation, type MutationCtx } from "../_generated/server";
import { attemptStreamId, isOpenAttempt } from "../inference/replyAttempt";
import { drainQueuedMessages } from "../messageQueue";
import { heldReplyContent } from "./heldReply";

/** How far back a chat is searched for an earlier offer to sign in. */
const EARLIER_MESSAGES = 50;

/**
 * Settles a reply before the model is asked, so the person can sign in to an
 * app again first. Their message stays, and the same reply starts over once
 * they are back, or when they go on without the app.
 *
 * A reply is held once. In a chat where they were already asked since the
 * sign-in ended, only a message that names the app is held. False means the
 * reply goes on.
 */
export const holdForSignIn = internalMutation({
  args: {
    assistantId: v.id("messages"),
    streamId: attemptStreamId,
    apps: v.array(v.object({ serverId: v.id("mcpServers"), name: v.string(), askedNow: v.boolean() })),
  },
  returns: v.boolean(),
  handler: async (ctx, { assistantId, streamId, apps }) => {
    const reply = await ctx.db.get(assistantId);
    if (!reply || !isOpenAttempt(reply, streamId) || reply.signInOffered) return false;

    const waitingFor: typeof apps = [];
    for (const app of apps) {
      const row = await ctx.db.get(app.serverId);
      // Unset when they signed in again since the app was asked.
      const endedAt = row?.userId === reply.userId ? row.authExpiredAt : undefined;
      if (endedAt === undefined) continue;
      if (app.askedNow || !(await wasOffered(ctx, reply, app.serverId, endedAt))) waitingFor.push(app);
    }
    if (waitingFor.length === 0) return false;

    await ctx.db.patch(assistantId, {
      status: "error",
      content: heldReplyContent(waitingFor),
      signInOffered: waitingFor.map(({ serverId }) => serverId),
      updatedAt: Date.now(),
    });
    await drainQueuedMessages(ctx, reply.threadId);
    return true;
  },
});

async function wasOffered(
  ctx: MutationCtx,
  reply: Doc<"messages">,
  serverId: Id<"mcpServers">,
  since: number,
): Promise<boolean> {
  const recent = await ctx.db
    .query("messages")
    .withIndex("by_thread_created_at", (q) => q.eq("threadId", reply.threadId))
    .order("desc")
    .take(EARLIER_MESSAGES);
  return recent.some(({ signInOffered, updatedAt }) => updatedAt >= since && signInOffered?.includes(serverId));
}
