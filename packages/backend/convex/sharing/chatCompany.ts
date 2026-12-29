import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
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

/* Whether someone who left a company, or moved to another, keeps opening the
   chats they made there is not decided. Until it is, they do: the check below
   runs only when FES_CHAT_OWNER_NEEDS_SEAT is exactly "on". It is about the
   chat's own person. Anyone else is judged by sharing/threadAccess.ts, and a
   share link by its token alone. */

type CompanyChat = Pick<Doc<"threads">, "workspaceId">;

function ownerNeedsSeat(): boolean {
  return process.env.FES_CHAT_OWNER_NEEDS_SEAT === "on";
}

/** The person's own chats that are still open to them. One seat lookup for a list. */
export async function openToOwner<Chat extends CompanyChat>(
  ctx: QueryCtx | MutationCtx,
  userId: string,
  chats: Chat[],
): Promise<Chat[]> {
  if (!ownerNeedsSeat()) return chats;
  const seat = await activeMembershipFor(ctx, userId);
  return chats.filter((chat) => !chat.workspaceId || chat.workspaceId === seat?.workspaceId);
}

/** True when this is the person's company chat and they may no longer open it. */
export async function closedToOwner(
  ctx: QueryCtx | MutationCtx,
  chat: CompanyChat,
  userId: string,
): Promise<boolean> {
  return (await openToOwner(ctx, userId, [chat])).length === 0;
}

/** The same, for a caller that holds only the chat's id. Reads nothing while the check is off. */
export async function chatIdClosedToOwner(
  ctx: QueryCtx | MutationCtx,
  threadId: Id<"threads">,
  userId: string,
): Promise<boolean> {
  if (!ownerNeedsSeat()) return false;
  const chat = await ctx.db.get(threadId);
  return chat !== null && (await closedToOwner(ctx, chat, userId));
}
