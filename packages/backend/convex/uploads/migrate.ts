import { v } from "convex/values";

import { internal } from "../_generated/api";
import { internalMutation, internalQuery } from "../_generated/server";

// Rollback reconcile for upload chat tracking (uploads.threadIds, see
// uploads/ownership.ts releaseThreadFiles and convex-standard section 8).
//
// Code from before this build can send a tracked file into another chat
// without adding that chat to the row's threadIds, so after such code ran
// the lists can't be trusted. The approved fallback is the env switch
// FES_UPLOAD_REFERENCE_DELETES=off (convex-standard section 8, Upload
// fallback), which keeps tracking and needs none of this; a raw revert to
// 18f0460 or earlier is prohibited. If a build that can lose tracking ever
// ran anyway:
//
// 1. Set the Convex env FES_UPLOAD_REFERENCE_DELETES=off before deploying
//    this build (or later), so no lock, purge or released hold deletes bytes.
// 2. Run
//      npx convex run uploads/migrate:untrackAfterRollback
//    (it returns the cutoff it fixed at its start) and wait until
//      npx convex run uploads/migrate:trackingHealth '{"before": <cutoff>}'
//    shows tracked 0 with isDone true (until isDone, pass continueCursor back
//    as "cursor"; every call must show tracked 0). Rows written after the
//    cutoff are this build's and track correctly. If the run has to be
//    retried (it stopped partway, or a page reads tracked above 0), call it
//    again with the cutoff it returned,
//      npx convex run uploads/migrate:untrackAfterRollback '{"cutoff": <cutoff>}'
//    and keep that same cutoff as trackingHealth's "before": a call without
//    it fixes a new, later cutoff, and the checks would no longer match the
//    run. Creation time is not
//    commit order, so keep the switch off and drain old writers (old tabs,
//    their queued and scheduled work) before starting the repair.
//    Every row then counts as from before tracking, which a lock, purge or
//    released hold never deletes.
// 3. Unset the env only after every open page has reloaded and no old
//    writer is left. Bytes already deleted can't be recovered.

const BATCH = 200;
/** Rows one trackingHealth call reads at most. */
export const TRACKING_HEALTH_PAGE = 1000;
/** Bytes one trackingHealth (or untrackAfterRollback batch) reads at most,
 *  well under a transaction's 16 MiB. */
const MAX_BYTES_READ = 4 * 1024 * 1024;
const CUTOFF_SLACK_MS = 1000;

/**
 * Clears threadIds (and threadsOverflow) on every uploads row created before
 * `cutoff`, a batch at a time, scheduling the next batch until done. A row
 * that lists a chat, overflowed or is a logo but has no attachedAt gets
 * attachedAt first, so the sweep never takes it once the list is gone. The
 * first call fixes the cutoff (a second past its start) and returns it; rows written
 * after it (by this build, tracking correctly) are not visited, so the run
 * always ends. The runbook keeps FES_UPLOAD_REFERENCE_DELETES off throughout,
 * so writes during the run can't delete anything.
 */
export const untrackAfterRollback = internalMutation({
  args: { cursor: v.optional(v.union(v.string(), v.null())), cutoff: v.optional(v.number()) },
  returns: v.object({ untracked: v.number(), done: v.boolean(), cutoff: v.number() }),
  handler: async (ctx, args) => {
    // A second past the start: a row created in the same millisecond as the
    // start is still covered, and untracking a newer row only keeps its bytes.
    const cutoff = args.cutoff ?? Date.now() + CUTOFF_SLACK_MS;
    const page = await ctx.db
      .query("uploads")
      .withIndex("by_creation_time", (q) => q.lt("_creationTime", cutoff))
      .paginate({ cursor: args.cursor ?? null, numItems: BATCH, maximumBytesRead: MAX_BYTES_READ });
    let untracked = 0;
    const now = Date.now();
    for (const row of page.page) {
      if (row.threadIds === undefined && row.threadsOverflow === undefined) continue;
      // The chat list (or overflow, or branding) is what keeps a row the
      // sweep would otherwise take; once it's cleared, attachedAt has to.
      const inUse = (row.threadIds?.length ?? 0) > 0 || Boolean(row.threadsOverflow) || Boolean(row.branding);
      await ctx.db.patch(row._id, {
        threadIds: undefined,
        threadsOverflow: undefined,
        ...(row.attachedAt === undefined && inUse ? { attachedAt: now } : {}),
      });
      untracked += 1;
    }
    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.uploads.migrate.untrackAfterRollback, {
        cursor: page.continueCursor,
        cutoff,
      });
    }
    return { untracked, done: page.isDone, cutoff };
  },
});

/**
 * Aggregate-only: how many uploads rows list their chats (tracked) and how
 * many don't (legacy). No ids. Pass `before` (the cutoff untrackAfterRollback
 * returned) to count only the rows it covers. One page per call, by Convex's
 * own cursor, at most TRACKING_HEALTH_PAGE rows and MAX_BYTES_READ bytes;
 * pass `continueCursor` back as `cursor` until `isDone`, adding the counts
 * up. Clean means every call read tracked 0 and the last one isDone.
 */
export const trackingHealth = internalQuery({
  args: { before: v.optional(v.number()), cursor: v.optional(v.union(v.string(), v.null())) },
  returns: v.object({
    tracked: v.number(),
    legacy: v.number(),
    isDone: v.boolean(),
    continueCursor: v.string(),
  }),
  handler: async (ctx, args) => {
    const page = await ctx.db
      .query("uploads")
      .withIndex("by_creation_time", (q) => (args.before === undefined ? q : q.lt("_creationTime", args.before)))
      .paginate({
        cursor: args.cursor ?? null,
        numItems: TRACKING_HEALTH_PAGE,
        maximumRowsRead: TRACKING_HEALTH_PAGE,
        maximumBytesRead: MAX_BYTES_READ,
      });
    let tracked = 0;
    let legacy = 0;
    for (const row of page.page) {
      if (row.threadIds === undefined) legacy += 1;
      else tracked += 1;
    }
    return { tracked, legacy, isDone: page.isDone, continueCursor: page.continueCursor };
  },
});
