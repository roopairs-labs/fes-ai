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

/**
 * Size of a locked chat's sealed body for `plainBytes` of plaintext:
 * "wlk1." + base64url(12-byte IV) + "." + base64url(ciphertext plus the
 * 16-byte GCM tag), unpadded (apps/v2/lib/locked/crypto.ts `seal`). About
 * 1.33 times the plaintext, so a locked message hits the limit at roughly
 * 750 KB of text.
 */
export function sealedMessageBytes(plainBytes: number): number {
  return 5 + 16 + 1 + Math.ceil((4 * (plainBytes + 16)) / 3);
}
