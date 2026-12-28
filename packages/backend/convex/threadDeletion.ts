import { v } from "convex/values";

import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalMutation, type MutationCtx } from "./_generated/server";
import { appError, mutation } from "./membership/guard";
import { canUseThread } from "./sharing/threadAccess";
import { removeThread } from "./threadCleanup";

/* Deleting a chat can be undone for a while. The chat leaves every list, search
   and shared link at once, doesn't open at its address and takes no messages.
   A reply that was being written goes on, so Undo brings back all of it.

   The tab that deleted it removes it for good when its Undo runs out
   (threads:deleteThread). A tab that was closed or reloaded never gets that
   far, so the server does it here.

   Each tab counts down on its own, so the server keeps which delete of a chat
   is still on, and only that one can be finished. Undo ends them all, in every
   tab, and also one that was pressed before it and gets here later. */

/** Longer than Undo stays up, which also waits while someone rests on it. */
const FINISH_AFTER_MS = 10 * 60 * 1000;

/** How long a tab from before this existed, which can't say which delete it is
 *  finishing, is refused after a newer tab deleted the chat or brought it back. */
const OLD_TABS_WAIT_MS = FINISH_AFTER_MS;

const args = {
  threadId: v.id("threads"),
  /** The tab's clock when the button was pressed. */
  pressedAt: v.number(),
  /** Which browser's clock that is. Tabs from before this existed send none. */
  clock: v.optional(v.string()),
};

const deletionOf = (ctx: MutationCtx, threadId: Id<"threads">) =>
  ctx.db
    .query("threadDeletions")
    .withIndex("by_threadId", (q) => q.eq("threadId", threadId))
    .unique();

async function requireOwnThread(ctx: MutationCtx, threadId: Id<"threads">) {
  const userId = (await ctx.auth.getUserIdentity())?.subject;
  const thread = await ctx.db.get(threadId);
  if (!userId || !(await canUseThread(ctx, thread, userId, "manage"))) {
    throw appError("THREAD_NOT_FOUND", "This chat no longer exists.");
  }
}

/** Delete was pressed. False when Undo was pressed after it, in another tab. */
export const start = mutation({
  args: { ...args, attempt: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { threadId, pressedAt, clock, attempt }) => {
    await requireOwnThread(ctx, threadId);
    const deletion = await deletionOf(ctx, threadId);
    // Two presses in one browser compare on its own clock, right or wrong.
    const { undoneAt, undoneOn } = deletion ?? {};
    const undone = undoneOn && undoneOn.clock === clock ? undoneOn.at : undoneAt;
    if (undone !== undefined && undone > pressedAt) return false;
    const pending = { attempt, updatedAt: Date.now() };
    if (deletion) await ctx.db.patch(deletion._id, pending);
    else await ctx.db.insert("threadDeletions", { threadId, ...pending });
    await ctx.db.patch(threadId, { deletedAt: pending.updatedAt });
    await ctx.scheduler.runAfter(FINISH_AFTER_MS, internal.threadDeletion.finish, { threadId, attempt });
    return true;
  },
});

/** Undo was pressed. */
export const undo = mutation({
  args,
  returns: v.null(),
  handler: async (ctx, { threadId, pressedAt, clock }) => {
    await requireOwnThread(ctx, threadId);
    const deletion = await deletionOf(ctx, threadId);
    const now = Date.now();
    const undone = {
      attempt: undefined,
      // A clock that runs ahead must not refuse the next delete elsewhere.
      undoneAt: Math.max(deletion?.undoneAt ?? 0, Math.min(pressedAt, now)),
      undoneOn: clock === undefined ? undefined : { clock, at: pressedAt },
      updatedAt: now,
    };
    if (deletion) await ctx.db.patch(deletion._id, undone);
    else await ctx.db.insert("threadDeletions", { threadId, ...undone });
    await ctx.db.patch(threadId, { deletedAt: undefined });
    return null;
  },
});

export const finish = internalMutation({
  args: { threadId: v.id("threads"), attempt: v.string() },
  returns: v.null(),
  handler: async (ctx, { threadId, attempt }) => {
    // Its tab did it, or it was brought back or deleted again since.
    if (!(await mayFinishDelete(ctx, threadId, attempt))) return null;
    await removeThread(ctx, { threadId, purge: false });
    return null;
  },
});

/** Whether a tab may finish its delete. Not once it was undone, or once another
 *  tab deleted the chat again and has its own Undo up. */
export async function mayFinishDelete(ctx: MutationCtx, threadId: Id<"threads">, attempt: string | undefined) {
  const deletion = await deletionOf(ctx, threadId);
  if (attempt !== undefined) return deletion?.attempt === attempt;
  if (deletion && deletion.updatedAt > Date.now() - OLD_TABS_WAIT_MS) {
    throw appError("DELETE_REPLACED", "This chat was deleted or brought back in another tab. Reload this page and try again.");
  }
  return true;
}

export async function forgetDeletion(ctx: MutationCtx, threadId: Id<"threads">) {
  const deletion = await deletionOf(ctx, threadId);
  if (deletion) await ctx.db.delete(deletion._id);
}
