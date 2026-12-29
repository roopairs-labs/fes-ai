import { v } from "convex/values";

import { internalMutation, internalQuery, type MutationCtx } from "../_generated/server";
import { holdsBillingSeat } from "../billing/workspace";
import { stopReply } from "../hostApps/endings";
import { endedSessionOf } from "../hostApps/work";
import { drainQueuedMessages } from "../messageQueue";
import { chatIdClosedToOwner } from "../sharing/chatCompany";
import { settledPhases } from "../validators";
import { ACCESS_ENDED_NOTICE, isStillAllowed } from "./guard";

/* The access re-check for a chat turn that runs after it was scheduled
   (turns.ts -> inference.runAssistantTurn). The stream calls
   endTurnIfAccessLost once before any model or tool work, and stillAllowed
   before each tool call. Title generation, also a model call scheduled by
   the send, checks threadOwnerStillAllowed. */

const LIVE = new Set(["thinking", "searching", "streaming"]);

/** Internal: isStillAllowed for actions. For a reply, also whether the session
 *  from a host app that asked for it is still open. */
export const stillAllowed = internalQuery({
  args: {
    userId: v.string(),
    billingWorkspaceId: v.optional(v.id("workspaces")),
    streamId: v.optional(v.string()),
  },
  returns: v.boolean(),
  handler: async (ctx, { userId, billingWorkspaceId, streamId }) => {
    if (!(await isStillAllowed(ctx, userId))) return false;
    if (streamId && (await endedSessionOf(ctx, streamId))) return false;
    return !billingWorkspaceId || await holdsBillingSeat(ctx, userId, billingWorkspaceId);
  },
});

/** Internal: isStillAllowed for the owner of a thread (title actions). */
export const threadOwnerStillAllowed = internalQuery({
  args: { threadId: v.id("threads") },
  returns: v.boolean(),
  handler: async (ctx, { threadId }) => {
    const thread = await ctx.db.get(threadId);
    return thread !== null && (await isStillAllowed(ctx, thread.userId));
  },
});

/** A reply in a company chat its owner can no longer open (off by default). */
async function replyInClosedChat(ctx: MutationCtx, streamId: string, userId: string): Promise<boolean> {
  const reply = await ctx.db
    .query("messages")
    .withIndex("by_stream_id", (q) => q.eq("streamId", streamId))
    .first();
  return reply !== null && (await chatIdClosedToOwner(ctx, reply.threadId, userId));
}

/**
 * Internal: true when the turn may run. Otherwise settles the reply with
 * ACCESS_ENDED_NOTICE in the same transaction and returns false, so the
 * caller stops before any model or tool call.
 */
export const endTurnIfAccessLost = internalMutation({
  args: { streamId: v.string(), userId: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { streamId, userId }) => {
    const ended = await endedSessionOf(ctx, streamId);
    if (ended) {
      await stopReply(ctx, streamId, ended);
      return false;
    }
    if ((await isStillAllowed(ctx, userId)) && !(await replyInClosedChat(ctx, streamId, userId))) return true;
    await settleWithAccessNotice(ctx, streamId, userId);
    return false;
  },
});

/**
 * Internal: settle the reply with ACCESS_ENDED_NOTICE unconditionally. For a
 * caller that already saw a denial inside its own transaction (the free-tier
 * claim): re-reading the seat here could find it restored a moment later
 * and leave the reply pending forever.
 */
export const settleAccessEnded = internalMutation({
  args: { streamId: v.string(), userId: v.string() },
  returns: v.null(),
  handler: async (ctx, { streamId, userId }) => {
    await settleWithAccessNotice(ctx, streamId, userId);
    return null;
  },
});

async function settleWithAccessNotice(
  ctx: MutationCtx,
  streamId: string,
  userId: string,
): Promise<void> {
  {
    const message = await ctx.db
      .query("messages")
      .withIndex("by_stream_id", (q) => q.eq("streamId", streamId))
      .first();
    if (message && message.role === "assistant" && message.userId === userId) {
      if (message.status && LIVE.has(message.status)) {
        const phases = settledPhases(message.phases);
        await ctx.db.patch(message._id, {
          status: "complete",
          content: ACCESS_ENDED_NOTICE,
          ...(phases && phases !== message.phases ? { phases } : {}),
          updatedAt: Date.now(),
        });
      }
      // Queued messages start their own turns, which end here the same way.
      await drainQueuedMessages(ctx, message.threadId);
    }
  }
}
