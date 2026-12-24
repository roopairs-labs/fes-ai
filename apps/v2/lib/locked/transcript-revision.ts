"use client";

import { useQuery } from "convex/react";
import { api } from "@whirl/backend/convex/_generated/api";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";

import { jsonEqual } from "@/lib/json-equal";
import type { ChatMessage } from "@/lib/messages";

/* A locked thread's transcript revision (threads.transcriptRevision) as this
   tab knows it. The server moves the revision on every transcript write; an
   edit or retry names the revision of the transcript it is acting on and is
   refused on a mismatch.

   There is no shared store of "the revision": the revision lives inside
   the one immutable snapshot object that also holds the rows it describes.
   That object is built only once every row of a delivered snapshot is
   decrypted, and set in a single state update, so whatever is rendered and
   whatever an edit or retry sends always come from the same snapshot. The
   tab's own writes don't move it either: the next subscription snapshot
   carries their rows and revision together. (A retry or edit button only
   appears once a reply is shown settled, which arrives in that same
   snapshot, so the tab's own finish never makes its next retry stale.) */

/** One opened transcript: the rows and the revision they were delivered
 *  with. Never mutated; replaced whole. */
export type LockedSnapshot = Readonly<{
  messages: ChatMessage[];
  /** Undefined while the revision query is still loading. */
  revision: number | undefined;
}>;

/**
 * Open one delivered snapshot (rows plus the revision delivered with them)
 * into a single snapshot object. Returns null when the caller moved on to a
 * newer delivery meanwhile.
 */
export async function openTranscriptSnapshot({
  rows,
  revision,
  openRow,
  isCurrent,
}: {
  rows: ChatMessage[];
  revision: number | null | undefined;
  openRow: (row: ChatMessage) => Promise<ChatMessage>;
  isCurrent: () => boolean;
}): Promise<LockedSnapshot | null> {
  const messages = await Promise.all(rows.map(openRow));
  if (!isCurrent()) return null;
  return Object.freeze({
    messages,
    revision: typeof revision === "number" ? revision : undefined,
  });
}

/**
 * The opened row for one delivered row: the previous opened object when
 * nothing about the row changed (same opened content and every other field
 * identical), else a new one. Never reused on content alone: a reply
 * stopped before its first word keeps an empty body but gets a new status
 * and updatedAt, and an edit must name that new version.
 */
export function reuseOpenedRow(
  before: ChatMessage | undefined,
  delivered: ChatMessage,
  content: string,
): ChatMessage {
  if (before && before.content === content && sameExceptContent(before, delivered)) {
    return before;
  }
  return { ...delivered, content };
}

/* By value, not by reference: Convex hands back fresh objects (phases,
   attachments) for every row of a page on any update, and those must not
   count as changes, or every row of the page re-renders. */
function sameExceptContent(a: ChatMessage, b: ChatMessage): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  keys.delete("content");
  for (const key of keys) {
    if (
      !jsonEqual(
        (a as Record<string, unknown>)[key],
        (b as Record<string, unknown>)[key],
      )
    ) {
      return false;
    }
  }
  return true;
}

/**
 * The previous snapshot itself when the new one holds the very same row
 * objects in the same order and the same revision, so a page update that
 * changed nothing hands React nothing new to render.
 */
export function keepIfUnchanged(
  previous: LockedSnapshot | undefined,
  next: LockedSnapshot,
): LockedSnapshot {
  if (
    previous &&
    previous.revision === next.revision &&
    previous.messages.length === next.messages.length &&
    previous.messages.every((row, index) => row === next.messages[index])
  ) {
    return previous;
  }
  return next;
}

/** What a locked edit names as "the chat I edited", taken from the rendered
 *  snapshot when the editor opens, not at submit, so a refresh that lands
 *  while the editor is open (another tab's edit) can't slip under it. */
export type LockedEditSnapshot = {
  transcriptRevision: number | undefined;
  promptUpdatedAt?: number;
  replyId: string | null;
  replyUpdatedAt?: number;
};

export function snapshotLockedEdit(
  snapshot: { messages: ChatMessage[]; revision: number | undefined },
  messageId: string,
): LockedEditSnapshot {
  const history = snapshot.messages;
  const index = history.findIndex((row) => row.id === messageId);
  const prompt = index >= 0 ? history[index] : undefined;
  const reply =
    index >= 0
      ? history.slice(index + 1).find((row) => row.role === "assistant")
      : undefined;
  return {
    transcriptRevision: snapshot.revision,
    ...(prompt?.updatedAt !== undefined ? { promptUpdatedAt: prompt.updatedAt } : {}),
    replyId: reply?.id ?? null,
    ...(reply?.updatedAt !== undefined ? { replyUpdatedAt: reply.updatedAt } : {}),
  };
}

/** The revision delivered alongside a locked thread's messages (the same
 *  client snapshot); undefined while loading or when not a locked thread. */
export function useDeliveredRevision(
  threadId: string | null | undefined,
): number | null | undefined {
  return useQuery(
    api.lockedThreads.transcriptRevisionFor,
    threadId ? { threadId: threadId as Id<"threads"> } : "skip",
  );
}
