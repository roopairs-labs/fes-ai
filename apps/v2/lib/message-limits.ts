/* The composer's side of the message size limit. The numbers and the
   wording come from the server's own module (convex/messageLimits.ts), so
   the composer refuses exactly what the server would. */
import {
  MAX_MESSAGE_BYTES,
  MESSAGE_TOO_LONG_ERROR,
  messageByteLength,
  sealedMessageBytes,
} from "@whirl/backend/convex/messageLimits";

export { MAX_MESSAGE_BYTES, MESSAGE_TOO_LONG_ERROR, messageByteLength, sealedMessageBytes };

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
