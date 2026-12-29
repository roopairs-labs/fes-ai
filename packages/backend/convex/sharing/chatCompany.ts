import type { Doc } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { activeMembershipFor } from "../membership/guard";

/* Which company a chat belongs to (threads.workspaceId). The server reads it
   from the person's seat, never from the caller's arguments. Only ordinary
   chats have one: a locked or incognito chat is nobody's but its owner's, and
   a chat from before this was recorded never gains it. */

/** Spread into the row of every new ordinary chat. */
export async function newChatCompany(
  ctx: MutationCtx,
  userId: string,
): Promise<Pick<Doc<"threads">, "workspaceId">> {
  const seat = await activeMembershipFor(ctx, userId);
  return seat ? { workspaceId: seat.workspaceId } : {};
}
