/* Limits on a chat message body, shared by the server (convex/turns.ts) and
   the composer (apps/v2/lib/message-limits.ts) so the two can't disagree.
   The browser imports this file: it depends on nothing but convex/values. */

import { getDocumentSize, type Value } from "convex/values";

/** Largest message body, in UTF-8 bytes, a send accepts. Just under the
 *  1 MiB document limit: anything bigger could never be stored. */
export const MAX_MESSAGE_BYTES = 1_000_000;

export const EMPTY_MESSAGE_ERROR = "Type a message or attach a file to send.";
export const MESSAGE_TOO_LONG_ERROR =
  "This message is too long to send. Attach it as a file instead.";
export const ATTACHMENTS_TOO_LONG_ERROR =
  "This message and the text read from its files are too long to send together. Send fewer or shorter files.";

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

/** Convex's limit on one document, system fields included: 1 MiB. */
export const MAX_DOCUMENT_BYTES = 1_048_576;

export const EDIT_TOO_LONG_ERROR = "This edit makes the message too long to save. Shorten it and try again.";
export const BRANCH_TOO_LARGE_ERROR =
  "A message in this chat is too large to copy into a branch, so no branch was made.";
/** The failed reply a queued turn gets when its row can't be written. */
export const QUEUED_TOO_LARGE_MESSAGE =
  "This message and the text read from its files were too long to send together, so it was not sent. Send fewer or shorter files.";

/**
 * A row's size exactly as Convex counts it against the document limit
 * (`getDocumentSize`, the backend's own formula), system fields included:
 * the body, attachments with the text read from text files and converted
 * documents, mentions, and every other stored field.
 */
export function messageRowBytes(row: object): number {
  return getDocumentSize(row as Record<string, Value>);
}

/** Why a new message row can't be written, or null: the body alone over
 *  MAX_MESSAGE_BYTES, or the whole row (files' text included) over it. */
export function newMessageRowProblem(row: { content: string }): string | null {
  if (messageByteLength(row.content) > MAX_MESSAGE_BYTES) return MESSAGE_TOO_LONG_ERROR;
  if (messageRowBytes(row) > MAX_MESSAGE_BYTES) return ATTACHMENTS_TOO_LONG_ERROR;
  return null;
}

/** Why an edit can't be saved, or null. The new body is held to the send
 *  limit; the row is refused only if it grows past MAX_MESSAGE_BYTES, so a
 *  row from before this check can always be shortened. */
export function editedRowProblem(before: object, after: { content: string }): string | null {
  if (messageByteLength(after.content) > MAX_MESSAGE_BYTES) return MESSAGE_TOO_LONG_ERROR;
  const size = messageRowBytes(after);
  return size > MAX_MESSAGE_BYTES && size > messageRowBytes(before) ? EDIT_TOO_LONG_ERROR : null;
}

/** Whether a row copied from one that already exists (a branch copy, a
 *  queued turn sent) can be written at all: within Convex's document limit.
 *  Those rows were valid when written, so the send limit (a margin under
 *  it) is never applied to them again. */
export function copiedRowFits(copy: object): boolean {
  return messageRowBytes(copy) <= MAX_DOCUMENT_BYTES;
}
