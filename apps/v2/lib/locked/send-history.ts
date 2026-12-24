import type { ChatMessage } from "../messages";

/* What the thread face last reported up to the chat column. `messages` is
   `undefined` while the transcript is still loading or being decrypted, and
   an array (possibly empty) once it is complete. */
export type ReportedTranscript = {
  threadId: string;
  messages: ChatMessage[] | undefined;
};

/**
 * The history a locked send hands the model, or null while it isn't ready.
 *
 * A locked turn carries its own history (the server can't read it), and an
 * empty history also marks the thread's first turn. So "still loading" must
 * never stand in for "empty": sending then would drop the conversation from
 * the model's context and re-title the thread from the new prompt.
 */
export function lockedSendHistory(
  reported: ReportedTranscript,
  threadId: string,
): ChatMessage[] | null {
  if (reported.threadId !== threadId || reported.messages === undefined) {
    return null;
  }
  return reported.messages;
}

export const LOCKED_HISTORY_LOADING =
  "This chat is still loading. Try again in a moment.";

/** A locked send whose chat was relocked or unlocked again between Send
 *  being pressed and the message leaving. */
export const LOCKED_SESSION_CHANGED =
  "This chat was locked again before your message went out. It was not sent.";
