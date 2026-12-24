import type { Doc, Id } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import { appError } from "./membership/guard";
import { canUseThread } from "./sharing/threadAccess";

/* Documents and visuals live only as long as the chat they were made in.
   A missing parent (deleted, purged incognito, never existed) is "not
   found", never "not incognito": writes from a late model stream are
   refused, links don't open and no token is minted. */

/** The artifact's chat when it still exists and still belongs to `userId`; else null. */
export async function liveParentThread(
  ctx: Pick<QueryCtx, "db">,
  threadId: Id<"threads">,
  userId: string,
): Promise<Doc<"threads"> | null> {
  const thread = await ctx.db.get(threadId);
  return (await canUseThread(ctx as QueryCtx, thread, userId, "manage")) ? thread : null;
}

/** Same, throwing THREAD_NOT_FOUND, for inserts a late stream may attempt. */
export async function requireLiveParentThread(
  ctx: Pick<QueryCtx, "db">,
  threadId: Id<"threads">,
  userId: string,
): Promise<Doc<"threads">> {
  const thread = await liveParentThread(ctx, threadId, userId);
  if (!thread) throw appError("THREAD_NOT_FOUND", "This chat no longer exists.");
  return thread;
}
