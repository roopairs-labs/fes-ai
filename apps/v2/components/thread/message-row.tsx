"use client";

import { memo, useCallback } from "react";

import { MessageScrollerItem } from "@/components/ui/message-scroller";
import type { EditedTags } from "@/lib/edited-tags";
import type { ChatMessage } from "@/lib/messages";
import type { DefaultModel } from "@/lib/models";
import { AssistantMessage } from "./assistant-message";
import { CompactionDivider } from "./compaction-divider";
import type { EditHandler } from "./thread-view";
import { UserMessage } from "./user-message";

/* One turn in the transcript, memoized.

   Every reactive update — a phase landing, a tool finishing — used to
   re-render every message in the thread, so the cost of one tool step grew
   with the length of the conversation. lib/messages.ts now carries
   unchanged messages across snapshots by reference, which is what lets this
   memo bite: a settled turn from an hour ago skips its whole subtree while
   the tail reply streams.

   The handlers stay message-taking props (rather than closures built per
   row upstream) for the same reason — a fresh closure per render would make
   the memo miss every time. Callers hand down stable identities. */
export const MessageRow = memo(function MessageRow({
  message,
  isAnchored,
  canRollback,
  onRetryMessage,
  onEditMessage,
  onEditStart,
  onBranchMessage,
  onRollbackMessage,
}: {
  message: ChatMessage;
  /** The scroller brings this row to the top when its turn is sent or
   *  retried. One question at a time (lib/use-anchored-question.ts). */
  isAnchored: boolean;
  /** Rollback is a checkpoint action: pointless on the last message, and
   *  off the table entirely while a reply is still writing itself. */
  canRollback: boolean;
  /** With `onDefaultModel`, the reply moves to FES AI's own model. */
  onRetryMessage?: (message: ChatMessage, onDefaultModel?: DefaultModel) => void;
  onEditMessage?: EditHandler;
  onEditStart?: (message: ChatMessage) => unknown;
  onBranchMessage?: (message: ChatMessage) => void;
  onRollbackMessage?: (message: ChatMessage) => void;
}) {
  const handleEdit = useCallback(
    (content: string, opened?: unknown, tags?: EditedTags) =>
      onEditMessage?.(message, content, opened, tags),
    [onEditMessage, message],
  );
  const handleEditStart = useCallback(
    () => onEditStart?.(message),
    [onEditStart, message],
  );
  const handleRetry = useCallback(
    () => onRetryMessage?.(message),
    [onRetryMessage, message],
  );
  const handleUseDefault = useCallback(
    (model: DefaultModel) => onRetryMessage?.(message, model),
    [onRetryMessage, message],
  );
  const handleBranch = useCallback(
    () => onBranchMessage?.(message),
    [onBranchMessage, message],
  );
  const handleRollback = useCallback(
    () => onRollbackMessage?.(message),
    [onRollbackMessage, message],
  );

  return (
    <MessageScrollerItem
      messageId={message.id}
      scrollAnchor={isAnchored}
    >
      {message.role === "user" ? (
        <UserMessage
          message={message}
          onEdit={onEditMessage ? handleEdit : undefined}
          onEditStart={onEditStart ? handleEditStart : undefined}
        />
      ) : (
        <AssistantMessage
          message={message}
          onRetry={onRetryMessage ? handleRetry : undefined}
          onUseDefault={onRetryMessage ? handleUseDefault : undefined}
          onBranch={onBranchMessage ? handleBranch : undefined}
          onRollback={
            onRollbackMessage && canRollback ? handleRollback : undefined
          }
        />
      )}
      {message.compactedAt && (
        <CompactionDivider compactedAt={message.compactedAt} />
      )}
    </MessageScrollerItem>
  );
});
