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
//    (it returns the cutoff it fixed at its start) and wait until
//      npx convex run uploads/migrate:trackingHealth '{"before": <cutoff>}'
//    shows tracked 0 with truncated false (when truncated, pass the returned
//    cursor back as "after" until truncated is false; every call shows 0).
//    Rows written after the cutoff are this build's and track correctly.
//    Every row then counts as from before tracking, which a lock, purge or
//    released hold never deletes.
// 3. Unset the env only after every open page has reloaded and no old
//    writer is left. Bytes already deleted can't be recovered.

const BATCH = 200;
/** Rows one trackingHealth page reads. */
export const TRACKING_HEALTH_PAGE = 1000;
/** trackingHealth stops before a page while less than this is left of the
 *  query's read budget (16 MiB), so it never comes near the limit. */
const HEALTH_READ_RESERVE = 8 * 1024 * 1024;
const HEALTH_MAX_PAGES = 10;

/**
 * Clears threadIds (and threadsOverflow) on every uploads row created before
 * `cutoff`, a batch at a time, scheduling the next batch until done. The
 * first call fixes the cutoff at its start and returns it; rows written
 * after it (by this build, tracking correctly) are not visited, so the run
 * always ends. The runbook keeps FES_UPLOAD_REFERENCE_DELETES off throughout,
 * so writes during the run can't delete anything.
 */
export const untrackAfterRollback = internalMutation({
  args: { cursor: v.optional(v.union(v.string(), v.null())), cutoff: v.optional(v.number()) },
  returns: v.object({ untracked: v.number(), done: v.boolean(), cutoff: v.number() }),
  handler: async (ctx, args) => {
    const cutoff = args.cutoff ?? Date.now();
    const page = await ctx.db
      .query("uploads")
      .withIndex("by_creation_time", (q) => q.lt("_creationTime", cutoff))
      .paginate({ cursor: args.cursor ?? null, numItems: BATCH });
    let untracked = 0;
    for (const row of page.page) {
      if (row.threadIds === undefined && row.threadsOverflow === undefined) continue;
      await ctx.db.patch(row._id, { threadIds: undefined, threadsOverflow: undefined });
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
 * returned) to count only the rows it covers. Reads pages of
 * TRACKING_HEALTH_PAGE rows while at least HEALTH_READ_RESERVE of the read
 * budget is left (at most HEALTH_MAX_PAGES); `truncated` is true when rows
 * are left, and `cursor` continues the count from there (pass it back as
 * `after` and add the counts up).
 */
export const trackingHealth = internalQuery({
  args: { before: v.optional(v.number()), after: v.optional(v.number()) },
  returns: v.object({
    tracked: v.number(),
    legacy: v.number(),
    truncated: v.boolean(),
    cursor: v.union(v.number(), v.null()),
  }),
  handler: async (ctx, args) => {
    let tracked = 0;
    let legacy = 0;
    let after = args.after;
    for (let page = 0; ; page += 1) {
      const { bytesRead, documentsRead } = await ctx.meta.getTransactionMetrics();
      const room =
        page < HEALTH_MAX_PAGES &&
        bytesRead.remaining >= HEALTH_READ_RESERVE &&
        documentsRead.remaining >= TRACKING_HEALTH_PAGE * 2;
      if (!room) return { tracked, legacy, truncated: true, cursor: after ?? null };
      const rows = await ctx.db
        .query("uploads")
        .withIndex("by_creation_time", (q) => {
          const from = after === undefined ? q : q.gt("_creationTime", after);
          return args.before === undefined ? from : from.lt("_creationTime", args.before);
        })
        .take(TRACKING_HEALTH_PAGE);
      for (const row of rows) {
        if (row.threadIds === undefined) legacy += 1;
        else tracked += 1;
      }
      if (rows.length < TRACKING_HEALTH_PAGE) return { tracked, legacy, truncated: false, cursor: null };
      after = rows[rows.length - 1]._creationTime;
    }
  },
});
