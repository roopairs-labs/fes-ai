/* The composer's side of the message size limit. The numbers and the
   wording come from the server's own module (convex/messageLimits.ts), so
   the composer refuses exactly what the server would. */
import {
  ATTACHMENTS_TOO_LONG_ERROR,
  MAX_MESSAGE_BYTES,
  MESSAGE_TOO_LONG_ERROR,
  messageByteLength,
  messageRowBytes,
  sealedMessageBytes,
} from "@whirl/backend/convex/messageLimits";

export {
  ATTACHMENTS_TOO_LONG_ERROR,
  MAX_MESSAGE_BYTES,
  MESSAGE_TOO_LONG_ERROR,
  messageByteLength,
  messageRowBytes,
  sealedMessageBytes,
};

/**
 * Whether a draft is over the limit as it would be stored: the trimmed text
 * for a normal chat, its sealed envelope (about 1.33 times larger) for a
 * locked one, whose server check counts the envelope.
 */
export function isOverMessageLimit(
  text: string,
  { sealed = false }: { sealed?: boolean } = {},
): boolean {
  const bytes = messageByteLength(text.trim());
  return (sealed ? sealedMessageBytes(bytes) : bytes) > MAX_MESSAGE_BYTES;
}

/**
 * Whether a normal chat's message is over the limit once the text read from
 * its files is counted: the body plus its attachments as the server stores
 * them (messageRowBytes). The server also counts the row's other fields
 * (mentions and the like), a few hundred bytes more, and has the final say.
 * Locked chats store no attachments.
 */
export function isOverRowLimit(text: string, attachments: readonly unknown[]): boolean {
  return messageRowBytes({ content: text.trim(), attachments }) > MAX_MESSAGE_BYTES;
}
