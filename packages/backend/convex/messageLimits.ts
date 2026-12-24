/* Limits on a chat message body, shared by the server (convex/turns.ts) and
   the composer (apps/v2/lib/message-limits.ts) so the two can't disagree.
   Dependency-free on purpose: the browser imports this file. */

/** Largest message body, in UTF-8 bytes, a send accepts. Just under the
 *  1 MiB document limit: anything bigger could never be stored. */
export const MAX_MESSAGE_BYTES = 1_000_000;

export const EMPTY_MESSAGE_ERROR = "Type a message or attach a file to send.";
export const MESSAGE_TOO_LONG_ERROR =
  "This message is too long to send. Attach it as a file instead.";

/** A body's size as the limit counts it: UTF-8 bytes, not characters. */
export function messageByteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}
