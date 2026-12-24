/* The composer's side of the message size limit. The numbers and the
   wording come from the server's own module (convex/messageLimits.ts), so
   the composer refuses exactly what the server would. */
import {
  MAX_MESSAGE_BYTES,
  MESSAGE_TOO_LONG_ERROR,
  messageByteLength,
} from "@whirl/backend/convex/messageLimits";

export { MAX_MESSAGE_BYTES, MESSAGE_TOO_LONG_ERROR, messageByteLength };

/** Whether a draft is over the limit as it would be sent (trimmed). */
export function isOverMessageLimit(text: string): boolean {
  return messageByteLength(text.trim()) > MAX_MESSAGE_BYTES;
}

/**
 * Whether a paste has to become a file attachment: placing it in the draft
 * (replacing the selection) would put the message over the limit. Inline is
 * not offered then, whatever the "ask before big paste" setting says,
 * because a draft over the limit can't be sent.
 */
export function pasteMustBeFile(
  draft: string,
  pasted: string,
  selection: { start: number; end: number },
): boolean {
  const next = draft.slice(0, selection.start) + pasted + draft.slice(selection.end);
  return isOverMessageLimit(next);
}
