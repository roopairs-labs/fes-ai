import { PersistentTextStreaming, type StreamId } from "@convex-dev/persistent-text-streaming";
import { v } from "convex/values";

import { components } from "./_generated/api";
import { internalMutation } from "./_generated/server";
import { LOCKED_THREAD_TITLE } from "./lockedThreads";
import { clearCompactionSummary } from "./threadCompaction";

// One-off clean-up of stored data nothing reads any more. Started by hand from
// scripts/unused-data.ts, which finds the ids (an app function can't list a
// component's rows) and also counts them without changing anything.

const streams = new PersistentTextStreaming(components.persistentTextStreaming);

/** Deletes the reply streams in `streamIds` that nothing reads any more. A
 *  reply is written through a stream and its row keeps the finished text, so a
 *  stream is only of use to a reply that names it, in a chat that isn't locked.
 *  Safe to repeat. Each delete schedules one function, so pass a few hundred at
 *  most. */
export const clearStreams = internalMutation({
  args: { streamIds: v.array(v.string()) },
  returns: v.object({ deleted: v.number(), kept: v.number() }),
  handler: async (ctx, { streamIds }) => {
    let deleted = 0;
    let kept = 0;
    for (const streamId of streamIds) {
      const reply = await ctx.db
        .query("messages")
        .withIndex("by_stream_id", (q) => q.eq("streamId", streamId))
        .first();
      const inUse = reply !== null && !(await ctx.db.get(reply.threadId))?.lock;
      const status = await ctx.runQuery(components.persistentTextStreaming.lib.getStreamStatus, { streamId });
      if (inUse || status === "pending" || status === "streaming") {
        kept += 1;
        continue;
      }
      if (reply) await ctx.db.patch(reply._id, { streamId: undefined });
      try {
        await streams.deleteStream(ctx, streamId as StreamId);
        deleted += 1;
      } catch {
        // Already gone.
      }
    }
    return { deleted, kept };
  },
});

/** Gives chats locked by older code the name and summary fields `lockThread`
 *  leaves today. Safe to repeat. Returns how many of `threadIds` are locked. */
export const resetLockedChats = internalMutation({
  args: { threadIds: v.array(v.id("threads")) },
  returns: v.number(),
  handler: async (ctx, { threadIds }) => {
    let reset = 0;
    for (const threadId of threadIds) {
      if (!(await ctx.db.get(threadId))?.lock) continue;
      await ctx.db.patch(threadId, {
        title: LOCKED_THREAD_TITLE,
        compactionBoundary: undefined,
        compactionMarkers: undefined,
        compactionStatus: undefined,
        compactionUpdatedAt: undefined,
        compactionSummary: undefined,
      });
      await clearCompactionSummary(ctx, threadId);
      reset += 1;
    }
    return reset;
  },
});
