import { ConvexError } from "convex/values";

/* What the composer shows when a send fails, and what it keeps. */

export const GENERIC_SEND_FAILURE = "That message didn't send. Try again?";

/**
 * The server's own words when it refused the send on purpose (a plain
 * string ConvexError such as "This message is too long to send"), else the
 * generic retry line. A refusal the user can't fix by retrying must say so.
 */
export function sendFailureMessage(error: unknown): string {
  if (error instanceof ConvexError && typeof error.data === "string") {
    const message = error.data.trim();
    if (message.length > 0) return message;
  }
  return GENERIC_SEND_FAILURE;
}

/**
 * The draft after a send that failed once its box was already cleared:
 * the sent text comes back, unless the user has started typing something
 * new in the meantime (that stays, and nothing is overwritten).
 */
export function draftAfterFailedSend(current: string, sent: string): string {
  return current.length === 0 ? sent : current;
}
