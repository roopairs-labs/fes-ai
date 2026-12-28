"use client";

import { memo, useCallback } from "react";

import { MessageScrollerItem } from "@/components/ui/message-scroller";
import type { ChatMessage } from "@/lib/messages";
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
  isLastQuestion,
  canRollback,
  onRetryMessage,
  onEditMessage,
  onEditStart,
  onBranchMessage,
  onRollbackMessage,
}: {
  message: ChatMessage;
  /** The scroller brings this row to the top when a turn is sent or retried.
   *  Only the last question: on a retry it goes to the oldest row marked that
   *  it hasn't been to yet, and that would be the start of the chat. */
  isLastQuestion: boolean;
  /** Rollback is a checkpoint action: pointless on the last message, and
   *  off the table entirely while a reply is still writing itself. */
  canRollback: boolean;
  onRetryMessage?: (message: ChatMessage) => void;
  onEditMessage?: EditHandler;
  onEditStart?: (message: ChatMessage) => unknown;
  onBranchMessage?: (message: ChatMessage) => void;
  onRollbackMessage?: (message: ChatMessage) => void;
}) {
  const handleEdit = useCallback(
    (content: string, opened?: unknown) => onEditMessage?.(message, content, opened),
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
      scrollAnchor={isLastQuestion}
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
