"use client";

import { memo, useCallback, useEffect } from "react";
import { useMutation } from "convex/react";
import { ConvexError } from "convex/values";
import { api } from "@whirl/backend/convex/_generated/api";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";

import { ThreadView } from "@/components/thread/thread-view";
import { useIsThreadOpen } from "@/lib/locked/keyring";
import {
  applyOwnWrite,
  useTranscriptRevision,
} from "@/lib/locked/transcript-revision";
import {
  type LockedEditSnapshot,
  snapshotLockedEdit,
  useLockedMessageActions,
  useLockedTranscript,
} from "@/lib/locked/use-locked-thread";
import type { ChatMessage } from "@/lib/messages";
import { NO_CAPTURE } from "@/lib/replay-guard";
import { showToast } from "@/lib/toasts";
import { cn } from "@/lib/utils";
import { LockedGate } from "./locked-gate";
import { LOCKED_HISTORY_LOADING } from "@/lib/locked/send-history";

/* The transcript for a locked thread. The plaintext counterpart to
   chat-view's LiveThread, and the same shape: a subscription that can throw
   lives in here so the error boundary above it catches, and the memo keeps
   the composer's own re-renders off the history.

   The differences are the whole feature. Bodies arrive sealed and are
   opened in this tab; the reply in flight isn't in the database at all;
   and with no key, there is simply nothing to draw.

   Branching is absent, not disabled — a branch would land in a thread with
   no lock of its own. The backend refuses it too. */

export const LockedThread = memo(function LockedThread({
  threadId,
  onMessages,
}: {
  threadId: string;
  /** Reports upward so the composer can wear its Stop button, exactly as
   *  LiveThread does. */
  onMessages: (threadId: string, messages: ChatMessage[] | undefined) => void;
}) {
  const isOpen = useIsThreadOpen(threadId);
  const messages = useLockedTranscript(threadId);
  /* Keeps this tab's copy of the transcript revision current, so an edit
     or retry names the transcript it is acting on. */
  useTranscriptRevision(isOpen ? threadId : null);
  const actions = useLockedMessageActions();
  /* Rollback only ever deletes rows, so it reads nothing and works on
     ciphertext exactly as it does on prose — a locked thread keeps its
     checkpoint menu. */
  const rollback = useMutation(api.threads.rollbackToMessage);

  useEffect(() => {
    onMessages(threadId, isOpen ? messages : []);
  }, [threadId, messages, isOpen, onMessages]);

  /* Retry and edit hand the model the whole history, so they wait for it
     like a send does (lib/locked/send-history.ts). */
  const handleRetry = useCallback(
    (message: ChatMessage) => {
      if (!messages) {
        showToast(LOCKED_HISTORY_LOADING);
        return;
      }
      void actions
        .retry(threadId, message, messages)
        .catch((error: unknown) =>
          showToast(
            error instanceof Error ? error.message : "FES AI cannot retry.",
          ),
        );
    },
    [actions, threadId, messages],
  );

  /* The editor snapshots what it is editing as it opens; the save names
     that, so another tab's change while the editor was open is refused
     instead of overwritten. */
  const handleEditStart = useCallback(
    (message: ChatMessage): LockedEditSnapshot =>
      snapshotLockedEdit(threadId, message.id, messages ?? []),
    [threadId, messages],
  );

  const handleEdit = useCallback(
    async (message: ChatMessage, content: string, opened?: unknown) => {
      if (!messages) {
        showToast(LOCKED_HISTORY_LOADING);
        throw new Error("Locked transcript still loading");
      }
      try {
        await actions.edit(
          threadId,
          message.id,
          content,
          messages,
          opened as LockedEditSnapshot | undefined,
        );
      } catch (error) {
        showToast(
          // A refusal (chat changed in another tab, page out of date)
          // carries its own words.
          error instanceof ConvexError && typeof error.data === "string"
            ? error.data
            : error instanceof Error
              ? error.message
              : "FES AI cannot save the change.",
        );
        // Rejecting reopens the editor with the typed text (UserMessage).
        throw error;
      }
    },
    [actions, threadId, messages],
  );

  const handleRollback = useCallback(
    (message: ChatMessage) => {
      void rollback({
        threadId: threadId as Id<"threads">,
        messageId: message.id as Id<"messages">,
      })
        .then((result) => applyOwnWrite(threadId, result.revision))
        .catch(() =>
        showToast("FES AI cannot delete the messages. Try again."),
      );
    },
    [rollback, threadId],
  );

  if (!isOpen) return <LockedGate threadId={threadId} />;

  return (
    /* Masked as well as unrecorded: `useSuppressReplay` in the chat face is
       what actually stops the recorder, and this is the backstop for the
       frame where something starts it anyway. */
    <div className={cn("h-full min-h-0", NO_CAPTURE)}>
      <ThreadView
        messages={messages}
        contentClassName="pt-14"
        onRetryMessage={handleRetry}
        onEditMessage={handleEdit}
        onEditStart={handleEditStart}
        onRollbackMessage={handleRollback}
      />
    </div>
  );
});
