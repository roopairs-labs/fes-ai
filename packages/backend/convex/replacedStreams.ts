import { PersistentTextStreaming, type StreamId } from "@convex-dev/persistent-text-streaming";
import { v } from "convex/values";

import { components, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalMutation, type MutationCtx } from "./_generated/server";

const streams = new PersistentTextStreaming(components.persistentTextStreaming);

const MINUTE = 60 * 1000;

/** How long to wait before each look at the new reply. Nearly every reply has
 *  ended by the first. The second is for one that was still being written, or
 *  that failed and was tried again. */
const LOOK_AFTER_MS = [15 * MINUTE, 24 * 60 * MINUTE];

/**
 * A retry, or an edit of the message before it, starts a reply over on a new
 * stream, and nothing opens the old one again. Call this in the mutation that
 * starts it over, with the reply as it was: its old stream is deleted once the
 * new reply is saved. A reply that fails keeps it.
 */
export async function deleteOnceReplaced(
  ctx: MutationCtx,
  reply: { _id: Id<"messages">; streamId?: string },
): Promise<void> {
  if (!reply.streamId) return;
  await ctx.scheduler.runAfter(LOOK_AFTER_MS[0]!, internal.replacedStreams.look, {
    messageId: reply._id,
    streamId: reply.streamId,
    looks: 1,
  });
}

export const look = internalMutation({
  args: { messageId: v.id("messages"), streamId: v.string(), looks: v.number() },
  returns: v.null(),
  handler: async (ctx, { messageId, streamId, looks }) => {
    const reply = await ctx.db.get(messageId);
    // A reply stopped before it said anything has saved nothing new. One that
    // was deleted has nothing left to go back to.
    const replaced =
      !reply || reply.status === "complete" || (reply.status === "stopped" && reply.content !== "");
    if (replaced) {
      try {
        await streams.deleteStream(ctx, streamId as StreamId);
      } catch {
        // Already gone.
      }
      return null;
    }
    const wait = LOOK_AFTER_MS[looks];
    if (wait !== undefined) {
      await ctx.scheduler.runAfter(wait, internal.replacedStreams.look, { messageId, streamId, looks: looks + 1 });
    }
    return null;
  },
});
