import type { Doc } from "../_generated/dataModel";

/* Which chats admin read may ever cover (docs/fes/workspaces-sharing-onboarding.md,
   section 6). Admin read isn't built. Whatever builds it asks this, on top of
   checking that the caller is an admin of the chat's workspace. A company is
   recorded on chats before its notice goes out, so this is what keeps those
   from becoming readable. */

export function adminReadMayCover(
  chat: Pick<Doc<"threads">, "workspaceId" | "createdAt" | "lock" | "incognito" | "deletedAt">,
  /** When its oldest message was written. A branch or a copy is a new chat
   *  that holds older words. */
  oldestMessageAt: number | null,
  announcement: Pick<Doc<"adminReadAnnouncements">, "workspaceId" | "announcedAt"> | null,
): boolean {
  if (!announcement || chat.workspaceId !== announcement.workspaceId) return false;
  if (chat.lock || chat.incognito || chat.deletedAt !== undefined) return false;
  const { announcedAt } = announcement;
  return chat.createdAt > announcedAt && (oldestMessageAt === null || oldestMessageAt > announcedAt);
}
