import { PersistentTextStreaming, type StreamId } from "@convex-dev/persistent-text-streaming";
import { v } from "convex/values";

import { components } from "./_generated/api";
import { internalMutation } from "./_generated/server";

// One-off clean-up of reply streams nothing reads any more. A reply is
// written through a stream and its row keeps the finished text, so a stream
// is only of use to a reply that names it, in a chat that isn't locked.
//
// An app function can't list a component's rows, so the ids come from
// scripts/old-streams.ts, which also counts them without changing anything.

const streams = new PersistentTextStreaming(components.persistentTextStreaming);

/** Deletes the streams in `streamIds` that nothing reads any more. Safe to
 *  repeat. Each delete schedules one function, so pass a few hundred at most. */
export const clear = internalMutation({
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
