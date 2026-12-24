import type { Id } from "@whirl/backend/convex/_generated/dataModel";

import type { ChatMessage } from "../messages";
import { isSealed, open as openEnvelope } from "./crypto";
import { retryWhileTranscriptChanges } from "./transcript-retry";

/* Removing a lock writes every body back as plain text, for good. Display
   can show a placeholder for a body that won't open; this path can't, or
   the placeholder would replace the real message forever. So here each
   sealed body is opened strictly: a row flagged sealed, or carrying a
   sealed envelope, must decrypt, and one that doesn't stops the whole
   removal before anything is written or the key is dropped. Rows that
   ride in the clear (an interrupted-turn notice, a gate rejection) pass
   through unchanged. */

export class UnlockDecryptError extends Error {
  constructor() {
    super(
      "FES AI cannot decrypt every message in this chat, so the lock stays on. Nothing was changed.",
    );
    this.name = "UnlockDecryptError";
  }
}

export type UnlockBody = {
  messageId: Id<"messages">;
  content: string;
  updatedAt: number | undefined;
};

/** Every body opened for the remove-lock write, or UnlockDecryptError. */
export async function openBodiesStrict(
  key: CryptoKey,
  messages: readonly ChatMessage[],
): Promise<UnlockBody[]> {
  return Promise.all(
    messages.map(async (message) => {
      const sealed = message.sealed === true || isSealed(message.content);
      let content = message.content;
      if (sealed) {
        try {
          content = await openEnvelope(key, message.content);
        } catch {
          throw new UnlockDecryptError();
        }
      }
      return {
        messageId: message.id as Id<"messages">,
        content,
        updatedAt: message.updatedAt,
      };
    }),
  );
}

/** Read, open strictly, write; read again if the transcript changed
 *  mid-read. `removeLock` runs only once every body has opened. Returns
 *  the rows it wrote back. */
export async function removeLockStrict(deps: {
  key: CryptoKey;
  readTranscript: () => Promise<ChatMessage[]>;
  readTitle: () => Promise<string>;
  removeLock: (args: { title: string; bodies: UnlockBody[] }) => Promise<unknown>;
}): Promise<ChatMessage[]> {
  return retryWhileTranscriptChanges(async () => {
    const [read, title] = await Promise.all([
      deps.readTranscript(),
      deps.readTitle(),
    ]);
    const bodies = await openBodiesStrict(deps.key, read);
    await deps.removeLock({ title, bodies });
    return read;
  });
}
