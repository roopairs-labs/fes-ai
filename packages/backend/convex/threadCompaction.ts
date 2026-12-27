import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";

/**
 * A thread's compaction summary, kept off the thread row. Same reasoning as
 * convex/artifactContent.ts: the sidebar reads EVERY thread a user owns on
 * every run, and a summary is a multi-KB block of prose that nothing in the
 * sidebar renders — it exists only to be fed back into the model.
 *
 * Everything else about compaction stays on the thread. The status, boundary,
 * timestamp and running cost are scalars; a marker is two numbers; and the
 * usage log is a handful of small entries that the usage page wants alongside
 * the threads it's already reading. None of them are worth a join.
 *
 * Rows written before the split keep their summary on the thread; reads fall
 * back to it and the next compaction migrates it. See
 * `convex/artifactBackfill.ts` for the sweep.
 */

type AnyCtx = QueryCtx | MutationCtx;

/** Time limit on the summary's model call. */
export const COMPACTION_TIMEOUT_MS = 4 * 60 * 1000;

/** A compaction still open after this has died: its model call was cut off a
 *  minute earlier. Convex runs an action at most once, so nothing else ends
 *  it (compaction.ts recoverCompaction). */
export const COMPACTION_STALE_MS = 5 * 60 * 1000;

/** Whether a compaction is running now. The composer blocks Send while one is. */
export function isCompacting(
  thread: Pick<Doc<"threads">, "compactionStatus" | "compactionUpdatedAt">,
  now: number = Date.now(),
): boolean {
  return (
    thread.compactionStatus === "compacting" &&
    now - (thread.compactionUpdatedAt ?? 0) < COMPACTION_STALE_MS
  );
}

/** When the last compaction ended without a summary, or 0. One that wrote a
 *  summary left a marker at that same moment. */
export function lastFailedAt({
  compactionUpdatedAt = 0,
  compactionMarkers = [],
}: Pick<Doc<"threads">, "compactionUpdatedAt" | "compactionMarkers">): number {
  return compactionMarkers.at(-1)?.createdAt === compactionUpdatedAt ? 0 : compactionUpdatedAt;
}

async function summaryRow(ctx: AnyCtx, threadId: Id<"threads">) {
  return await ctx.db
    .query("threadCompaction")
    .withIndex("by_thread", (q) => q.eq("threadId", threadId))
    .unique();
}

/** A thread's compaction summary, wherever it currently lives. */
export async function readCompactionSummary(
  ctx: AnyCtx,
  thread: Doc<"threads">,
): Promise<string | undefined> {
  const row = await summaryRow(ctx, thread._id);
  if (row) return row.summary;
  return thread.compactionSummary;
}

/**
 * Upsert a thread's compaction summary, clearing the legacy copy off the
 * thread row on the way past so it never carries one again.
 */
export async function writeCompactionSummary(
  ctx: MutationCtx,
  thread: Doc<"threads">,
  summary: string,
): Promise<void> {
  const existing = await summaryRow(ctx, thread._id);
  if (existing) {
    await ctx.db.patch(existing._id, { summary });
  } else {
    await ctx.db.insert("threadCompaction", { threadId: thread._id, summary });
  }

  if (thread.compactionSummary !== undefined) {
    await ctx.db.patch(thread._id, { compactionSummary: undefined });
  }
}

/** End a compaction that produced no summary. */
export async function endCompaction(
  ctx: MutationCtx,
  thread: Doc<"threads">,
): Promise<void> {
  const summary = await readCompactionSummary(ctx, thread);
  await ctx.db.patch(thread._id, {
    compactionStatus: summary ? "ready" : "idle",
    compactionUpdatedAt: Date.now(),
  });
}

/** The prompt a message belongs to: itself, or the last one before a reply. */
async function promptFor(ctx: MutationCtx, message: Doc<"messages">) {
  if (message.role === "user") return message;
  const earlier = ctx.db
    .query("messages")
    .withIndex("by_thread_created_at", (q) =>
      q.eq("threadId", message.threadId).lt("createdAt", message.createdAt),
    )
    .order("desc");
  for await (const row of earlier) {
    if (row.role === "user") return row;
  }
  return message;
}

/**
 * A retry or an edit rewrites a turn in place. Take that turn, and what
 * follows it, back out of the summary: the model then gets the prompt now and
 * the new reply in later turns. A summary still being written describes the
 * old version, so the chat stops waiting for it.
 */
export async function reopenTurn(
  ctx: MutationCtx,
  thread: Doc<"threads">,
  message: Doc<"messages">,
): Promise<void> {
  if (thread.compactionStatus === "compacting") await endCompaction(ctx, thread);
  if (!thread.compactionBoundary) return;
  const boundary = await ctx.db.get(thread.compactionBoundary);
  const prompt = await promptFor(ctx, message);
  if (!boundary || boundary.createdAt < prompt.createdAt) return;

  const previous = await ctx.db
    .query("messages")
    .withIndex("by_thread_created_at", (q) =>
      q.eq("threadId", thread._id).lt("createdAt", prompt.createdAt),
    )
    .order("desc")
    .first();
  // The "Earlier context compacted" line in the chat moves with the boundary.
  const markers = thread.compactionMarkers?.flatMap((marker) => {
    if (marker.messageId !== boundary._id) return [marker];
    return previous ? [{ ...marker, messageId: previous._id }] : [];
  });
  if (previous) {
    await ctx.db.patch(thread._id, {
      compactionBoundary: previous._id,
      compactionMarkers: markers,
    });
    return;
  }
  // Nothing is left before this turn for a summary to cover.
  await clearCompactionSummary(ctx, thread._id);
  await ctx.db.patch(thread._id, {
    compactionBoundary: undefined,
    compactionMarkers: markers,
    compactionSummary: undefined,
    compactionStatus: "idle",
  });
}

/**
 * Forget a thread's summary — used when a rollback deletes the boundary it
 * condensed up to, so inference goes back to reading the real messages.
 */
export async function clearCompactionSummary(
  ctx: MutationCtx,
  threadId: Id<"threads">,
): Promise<void> {
  const row = await summaryRow(ctx, threadId);
  if (row) await ctx.db.delete(row._id);
}
