import { ConvexError } from "convex/values";

/* What the composer shows when a send fails, and what it keeps. */

export const GENERIC_SEND_FAILURE = "That message didn't send. Try again?";

/** The same for a saved edit to a message. */
export const GENERIC_EDIT_FAILURE = "FES AI cannot save the change. Try again?";

/**
 * The server's own words when it refused the send (or edit) on purpose (a
 * plain string ConvexError such as "This message is too long to send"),
 * else the generic retry line. A refusal the user can't fix by retrying
 * must say so.
 */
export function sendFailureMessage(
  error: unknown,
  fallback: string = GENERIC_SEND_FAILURE,
): string {
  if (error instanceof ConvexError && typeof error.data === "string") {
    const message = error.data.trim();
    if (message.length > 0) return message;
  }
  return fallback;
}

/**
 * The draft after a send that failed once its box was already cleared:
 * the sent text comes back, unless the user has started typing something
 * new in the meantime (that stays, and nothing is overwritten).
 */
export function draftAfterFailedSend(current: string, sent: string): string {
  return current.length === 0 ? sent : current;
}

/** Where the composer is: which chat, and who is signed in. */
export type ComposerPlace = {
  threadId: string | null | undefined;
  userId: string | null | undefined;
};

/**
 * The draft after a failed send in a locked chat, or null to leave the
 * composer alone. The composer is shared by every chat, and a locked
 * prompt is plaintext that must never land anywhere else: it comes back
 * only when the composer is still in the same chat, for the same signed-in
 * user, and that chat is still unlocked in this tab. Otherwise it is
 * dropped.
 */
export function lockedDraftAfterFailedSend({
  current,
  sent,
  from,
  now,
  stillUnlocked,
}: {
  current: string;
  sent: string;
  from: ComposerPlace;
  now: ComposerPlace;
  stillUnlocked: boolean;
}): string | null {
  const samePlace =
    !!from.threadId &&
    !!from.userId &&
    now.threadId === from.threadId &&
    now.userId === from.userId;
  if (!samePlace || !stillUnlocked) return null;
  return draftAfterFailedSend(current, sent);
}
