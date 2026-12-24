import { v } from "convex/values";

import { internal } from "../_generated/api";
import { internalMutation, internalQuery } from "../_generated/server";

// Rollback reconcile for upload chat tracking (uploads.threadIds, see
// uploads/ownership.ts releaseThreadFiles and convex-standard section 8).
//
// Code from before this build can send a tracked file into another chat
// without adding that chat to the row's threadIds, so after such code ran
// the lists can't be trusted. The approved fallback is the prepared rollback
// build (fes/upload-lifecycle-rollback), which keeps tracking and needs none
// of this; a raw revert to 18f0460 or earlier is prohibited. If a build that
// can lose tracking ever ran anyway:
//
// 1. Set the Convex env FES_UPLOAD_REFERENCE_DELETES=off before deploying
//    this build (or later), so no lock, purge or released hold deletes bytes.
// 2. Run
//      npx convex run uploads/migrate:untrackAfterRollback
//    and wait until
//      npx convex run uploads/migrate:trackingHealth
//    shows tracked 0 with truncated false (on a bigger table, pass each
//    returned cursor back until truncated is false, and every page shows 0).
//    Every row then counts as from before tracking, which a lock, purge or
//    released hold never deletes.
// 3. Unset the env only after every open page has reloaded and no old
//    writer is left. Bytes already deleted can't be recovered.

const BATCH = 200;
/** Rows one trackingHealth call reads. */
export const TRACKING_HEALTH_SCAN_LIMIT = 10_000;

/**
 * Clears threadIds (and threadsOverflow) on every uploads row, a batch at a
 * time, scheduling the next batch until the table is done.
 */
export const untrackAfterRollback = internalMutation({
  args: { cursor: v.optional(v.union(v.string(), v.null())) },
  returns: v.object({ untracked: v.number(), done: v.boolean() }),
  handler: async (ctx, args) => {
    const page = await ctx.db.query("uploads").paginate({ cursor: args.cursor ?? null, numItems: BATCH });
    let untracked = 0;
    for (const row of page.page) {
      if (row.threadIds === undefined && row.threadsOverflow === undefined) continue;
      await ctx.db.patch(row._id, { threadIds: undefined, threadsOverflow: undefined });
      untracked += 1;
    }
    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.uploads.migrate.untrackAfterRollback, {
        cursor: page.continueCursor,
      });
    }
    return { untracked, done: page.isDone };
  },
});

/**
 * Aggregate-only: how many uploads rows list their chats (tracked) and how
 * many don't (legacy). No ids. Reads at most TRACKING_HEALTH_SCAN_LIMIT rows;
 * `truncated` is true when more are left, and `cursor` continues the count
 * from there (pass it back and add the counts up).
 */
export const trackingHealth = internalQuery({
  args: { cursor: v.optional(v.union(v.string(), v.null())) },
  returns: v.object({
    tracked: v.number(),
    legacy: v.number(),
    truncated: v.boolean(),
    cursor: v.union(v.string(), v.null()),
  }),
  handler: async (ctx, args) => {
    const page = await ctx.db
      .query("uploads")
      .paginate({ cursor: args.cursor ?? null, numItems: TRACKING_HEALTH_SCAN_LIMIT });
    let tracked = 0;
    let legacy = 0;
    for (const row of page.page) {
      if (row.threadIds === undefined) legacy += 1;
      else tracked += 1;
    }
    return { tracked, legacy, truncated: !page.isDone, cursor: page.isDone ? null : page.continueCursor };
  },
});
