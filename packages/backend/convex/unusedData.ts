import { PersistentTextStreaming, type StreamId } from "@convex-dev/persistent-text-streaming";
import { v } from "convex/values";

import { components } from "./_generated/api";
import { internalMutation, type MutationCtx } from "./_generated/server";
import { bumpTranscriptRevision, LOCKED_REPLY_FAILED, LOCKED_THREAD_TITLE } from "./lockedThreads";
import { clearCompactionSummary } from "./threadCompaction";

// One-off clean-up of old stored data: what nothing reads any more, and what
// failed replies in locked chats say. Started by hand from
// scripts/unused-data.ts, which finds the ids (an app function can't list a
// component's rows) and also counts them without changing anything.

const streams = new PersistentTextStreaming(components.persistentTextStreaming);

/** Whether a call can take one more id. A changed row is saved whole and counts
 *  as read twice, so 2 MiB read is about 1 MiB saved. The smallest deployment
 *  saves 4 MiB a second for everyone, and refuses what comes on top. */
async function hasRoom(ctx: MutationCtx) {
  const { bytesRead } = await ctx.meta.getTransactionMetrics();
  return bytesRead.used < 2 * 1024 * 1024;
}

/** Deletes the reply streams in `streamIds` that nothing reads any more. A
 *  reply is written through a stream and its row keeps the finished text, so a
 *  stream is only of use to a reply that names it, in a chat that isn't locked.
 *  Safe to repeat. `done` is how many ids it got to. Each delete schedules one
 *  function, so pass a few hundred at most. */
export const clearStreams = internalMutation({
  args: { streamIds: v.array(v.string()) },
  returns: v.object({ done: v.number(), deleted: v.number(), kept: v.number() }),
  handler: async (ctx, { streamIds }) => {
    let done = 0;
    let deleted = 0;
    let kept = 0;
    for (const streamId of streamIds) {
      if (!(await hasRoom(ctx))) break;
      done += 1;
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
    return { done, deleted, kept };
  },
});

/** Gives chats locked by older code the name and summary fields `lockThread`
 *  leaves today. Safe to repeat. `done` is how many ids it got to. */
export const resetLockedChats = internalMutation({
  args: { threadIds: v.array(v.id("threads")) },
  returns: v.object({ done: v.number(), reset: v.number() }),
  handler: async (ctx, { threadIds }) => {
    let done = 0;
    let reset = 0;
    for (const threadId of threadIds) {
      if (!(await hasRoom(ctx))) break;
      done += 1;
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
    return { done, reset };
  },
});

/** Gives failed replies in locked chats the sentence `finishLockedTurn` gives
 *  one today when nothing sealed comes with it. A sealed reply keeps its own.
 *  Safe to repeat. `done` is how many ids it got to. */
export const resetFailedReplies = internalMutation({
  args: { messageIds: v.array(v.id("messages")) },
  returns: v.object({ done: v.number(), reset: v.number() }),
  handler: async (ctx, { messageIds }) => {
    let done = 0;
    let reset = 0;
    for (const messageId of messageIds) {
      if (!(await hasRoom(ctx))) break;
      done += 1;
      const reply = await ctx.db.get(messageId);
      if (reply?.status !== "error" || reply.sealed) continue;
      if (reply.content === "" || reply.content === LOCKED_REPLY_FAILED) continue;
      const thread = await ctx.db.get(reply.threadId);
      if (!thread?.lock) continue;
      await ctx.db.patch(messageId, { content: LOCKED_REPLY_FAILED, updatedAt: Date.now() });
      await bumpTranscriptRevision(ctx, reply.threadId, thread);
      reset += 1;
    }
    return { done, reset };
  },
});
