import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { activeMembershipFor } from "../membership/guard";
import { canUseThread } from "../sharing/threadAccess";

/** A reply and its chat, when this person may search the stores from it: the
 *  chat is theirs, it is neither locked nor incognito, and they hold a seat.
 *  Null otherwise. */
export async function searchableReply(
  ctx: QueryCtx,
  messageId: Id<"messages">,
  userId: string,
): Promise<{ reply: Doc<"messages">; thread: Doc<"threads"> } | null> {
  const reply = await ctx.db.get(messageId);
  const thread = reply && (await ctx.db.get(reply.threadId));
  if (!reply || !thread || thread.lock || thread.incognito) return null;
  if (!(await canUseThread(ctx, thread, userId, "post"))) return null;
  return (await activeMembershipFor(ctx, userId)) ? { reply, thread } : null;
}
