import { v } from "convex/values";

import type { Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { appError, mutation } from "./membership/guard";
import { canUseThread } from "./sharing/threadAccess";

/* A tab shows Undo for a while before it deletes a chat for good, and each tab
   counts that down on its own. So the server keeps which delete of a chat is
   still on, and only that one can be finished (threads:deleteThread). Undo ends
   them all, in every tab, and also one that was pressed before it and gets here
   later. */

/** How long a tab from before this existed, which can't say which delete it is
 *  finishing, is refused after a newer tab deleted the chat or brought it back.
 *  Longer than its Undo stays up, which also waits while someone rests on it. */
const OLD_TABS_WAIT_MS = 10 * 60 * 1000;

const args = {
  threadId: v.id("threads"),
  /** The tab's clock when the button was pressed. */
  pressedAt: v.number(),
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
  handler: async (ctx, { threadId, pressedAt, attempt }) => {
    await requireOwnThread(ctx, threadId);
    const deletion = await deletionOf(ctx, threadId);
    if (deletion?.undoneAt !== undefined && deletion.undoneAt > pressedAt) return false;
    const pending = { attempt, updatedAt: Date.now() };
    if (deletion) await ctx.db.patch(deletion._id, pending);
    else await ctx.db.insert("threadDeletions", { threadId, ...pending });
    return true;
  },
});

/** Undo was pressed. */
export const undo = mutation({
  args,
  returns: v.null(),
  handler: async (ctx, { threadId, pressedAt }) => {
    await requireOwnThread(ctx, threadId);
    const deletion = await deletionOf(ctx, threadId);
    const now = Date.now();
    const undone = {
      attempt: undefined,
      // A clock that runs ahead must not refuse the next delete.
      undoneAt: Math.max(deletion?.undoneAt ?? 0, Math.min(pressedAt, now)),
      updatedAt: now,
    };
    if (deletion) await ctx.db.patch(deletion._id, undone);
    else await ctx.db.insert("threadDeletions", { threadId, ...undone });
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
