import { v } from "convex/values";

import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, type MutationCtx } from "./_generated/server";
import { appError, mutation } from "./membership/guard";
import { canUseThread } from "./sharing/threadAccess";
import { removeThread } from "./threadCleanup";

/* Deleting a chat can be undone for a while. The chat leaves every list, search
   and shared link at once, and the tab that deleted it removes it for good when
   its Undo runs out (threads:deleteThread). A tab that was closed or reloaded
   never gets that far, so the server does it here. */

/** Longer than Undo stays up, which also waits while someone rests on it. */
const FINISH_AFTER_MS = 10 * 60 * 1000;

/** Whether its owner deleted this chat and could still take that back. */
export const isBeingDeleted = (thread: Pick<Doc<"threads">, "deletedAt">) =>
  thread.deletedAt !== undefined;

async function requireOwnThread(ctx: MutationCtx, threadId: Id<"threads">) {
  const userId = (await ctx.auth.getUserIdentity())?.subject;
  const thread = await ctx.db.get(threadId);
  if (!userId || !(await canUseThread(ctx, thread, userId, "manage"))) {
    throw appError("THREAD_NOT_FOUND", "This chat no longer exists.");
  }
}

export const start = mutation({
  args: { threadId: v.id("threads") },
  returns: v.null(),
  handler: async (ctx, { threadId }) => {
    await requireOwnThread(ctx, threadId);
    const deletedAt = Date.now();
    await ctx.db.patch(threadId, { deletedAt });
    await ctx.scheduler.runAfter(FINISH_AFTER_MS, internal.threadDeletion.finish, { threadId, deletedAt });
    return null;
  },
});

export const undo = mutation({
  args: { threadId: v.id("threads") },
  returns: v.null(),
  handler: async (ctx, { threadId }) => {
    await requireOwnThread(ctx, threadId);
    await ctx.db.patch(threadId, { deletedAt: undefined });
    return null;
  },
});

export const finish = internalMutation({
  args: { threadId: v.id("threads"), deletedAt: v.number() },
  returns: v.null(),
  handler: async (ctx, { threadId, deletedAt }) => {
    const thread = await ctx.db.get(threadId);
    // Brought back since, or deleted again with a later end.
    if (thread?.deletedAt !== deletedAt) return null;
    await removeThread(ctx, { threadId, purge: false });
    return null;
  },
});
