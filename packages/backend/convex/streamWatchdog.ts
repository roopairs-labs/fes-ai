import {
  PersistentTextStreaming,
  type StreamId,
} from "@convex-dev/persistent-text-streaming";

import { v } from "convex/values";

import { components } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { internalMutation } from "./_generated/server";
import { returnFreeMessage } from "./freeTier/usage";
import { bumpIfLocked } from "./lockedThreads";
import { drainQueuedMessages } from "./messageQueue";
import { settledPhases } from "./validators";

// The reliability backstop for assistant turns. Generation runs inside an HTTP
// action anchored to the sender's connection — if that action dies mid-flight
// (the tab is backgrounded or loses its network, the isolate crashes, a
// provider request hangs forever), NOTHING writes a terminal status: the
// message sits in "thinking"/"streaming" and the UI shimmers until the user
// gives up and mashes stop or retry. This cron finds those corpses and settles
// them: salvaged partial text lands as a cut-short "stopped" reply, an empty
// one becomes a clear, retryable error.
//
// Liveness comes from `heartbeatAt`, stamped when a reply is created and then
// every ~25s by the live handler (see inference/stream.ts). Three missed
// minutes of beats means the handler is gone — every write path it has would
// also have refreshed the stamp.

const persistentTextStreaming = new PersistentTextStreaming(
  components.persistentTextStreaming,
);

// Generous relative to the ~25s beat: a healthy handler misses this only if
// the deployment itself is having a very bad time.
const STALE_AFTER_MS = 3 * 60 * 1000;

// Per-status cap per sweep. Only replies that have gone quiet count towards
// it, so it only matters when many die at once: the next sweep takes the rest.
const SWEEP_BATCH = 50;

const LIVE_STATUSES = ["thinking", "searching", "streaming"] as const;

export const INTERRUPTED_TURN_MESSAGE =
  "This reply was interrupted before it could finish: the connection to the model dropped mid-turn. Retry to run it again.";

export const sweepStuckAssistantTurns = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    let reaped = 0;

    for (const status of LIVE_STATUSES) {
      // Longest silent first, so replies that are still running never take up
      // the batch and hide a dead one. A row without a heartbeat sorts before
      // all the others, so it is read too.
      const candidates = await ctx.db
        .query("messages")
        .withIndex("by_status_and_heartbeatAt", (q) =>
          q.eq("status", status).lte("heartbeatAt", now - STALE_AFTER_MS),
        )
        .take(SWEEP_BATCH);

      for (const message of candidates) {
        // Rows without a heartbeat fall back to their last known write, so
        // one that was only just sent is left alone.
        const lastAlive =
          message.heartbeatAt ??
          Math.max(message.updatedAt ?? 0, message.createdAt);
        if (now - lastAlive < STALE_AFTER_MS) continue;

        // Salvage whatever streamed before the handler died — the text lives
        // in the streaming component, not on the message row.
        let salvaged = "";
        if (message.streamId) {
          try {
            const body = await persistentTextStreaming.getStreamBody(
              ctx,
              message.streamId as StreamId,
            );
            salvaged = body?.text ?? "";
          } catch {
            // The stream row was already cleaned up — nothing to salvage.
          }
        }

        const phases = settledPhases(message.phases);
        const phasePatch =
          phases && phases !== message.phases ? { phases } : {};

        if (salvaged.trim().length > 0) {
          // A visible partial reply reads honestly as cut short.
          await ctx.db.patch(message._id, {
            status: "stopped",
            content: salvaged,
            ...phasePatch,
            updatedAt: now,
          });
        } else {
          await ctx.db.patch(message._id, {
            status: "error",
            content: INTERRUPTED_TURN_MESSAGE,
            ...phasePatch,
            updatedAt: now,
          });
        }
        // Nobody asked for it to end here, partial text or not.
        await returnFreeMessage(ctx, message.streamId);
        reaped += 1;
        // A reaped locked reply is a transcript write: tabs holding the old
        // revision must not edit or retry against it unseen.
        await bumpIfLocked(ctx, message.threadId);
        // The corpse counted as a running reply until now — anything queued
        // behind it can finally go.
        await drainQueuedMessages(ctx, message.threadId);
        console.warn("assistant_turn_reaped", {
          assistantId: message._id,
          threadId: message.threadId,
          status,
          lastAliveAgoMs: now - lastAlive,
          salvagedChars: salvaged.length,
        });
      }
    }

    return reaped;
  },
});

const LIVE: ReadonlySet<string> = new Set(LIVE_STATUSES);

/** The patch that settles a turn whose handler failed, or null when the row
 *  already has a terminal status (the handler wrote its own error). Saved
 *  cards stay; only phases still shimmering are dropped. */
export function failedTurnPatch(
  message: Pick<Doc<"messages">, "status" | "phases">,
  content: string,
  now: number,
) {
  if (!message.status || !LIVE.has(message.status)) return null;
  const phases = settledPhases(message.phases);
  return {
    status: "error" as const,
    content,
    ...(phases && phases !== message.phases ? { phases } : {}),
    updatedAt: now,
  };
}

/* The handler threw before it could write a terminal status (QA prompt 27:
   the turn's first read timed out). Settle the reply now instead of leaving
   it in Thinking for the watchdog's three-minute window. */
export const failTurnForStream = internalMutation({
  args: { streamId: v.string(), content: v.string() },
  handler: async (ctx, { streamId, content }) => {
    const message = await ctx.db
      .query("messages")
      .withIndex("by_stream_id", (q) => q.eq("streamId", streamId))
      .first();
    if (!message || message.role !== "assistant") return false;
    const patch = failedTurnPatch(message, content, Date.now());
    if (!patch) return false;
    await ctx.db.patch(message._id, patch);
    await returnFreeMessage(ctx, streamId);
    await drainQueuedMessages(ctx, message.threadId);
    return true;
  },
});
