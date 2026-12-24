"use client";

import { useMemo } from "react";
import { usePaginatedQuery } from "convex/react";
import { api } from "@whirl/backend/convex/_generated/api";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";

import {
  mergeAttachments,
  olderFilesState,
  type RawAttachment,
  type ThreadAttachment,
} from "./paged-lists";

/* The Files pill's uploads for a thread, independent of how far the
   transcript has scrolled: messages:listAttachmentsPage through Convex's
   usePaginatedQuery, newest messages first. Reactive, so a new upload
   appears and a deleted message's files disappear on their own. Each page
   covers up to ATTACHMENT_PAGE messages; older pages load only when asked
   ("Load older files"), so opening a thread reads one bounded page. */

export const ATTACHMENT_PAGE = 100;

export type ThreadAttachmentsState = {
  attachments: ThreadAttachment[];
  /** Older messages exist that haven't been checked for files yet, or a
   *  page of them is loading: the "Load older files" row stays mounted. */
  canLoadOlder: boolean;
  loadingOlder: boolean;
  loadOlder: () => void;
};

export function useThreadAttachments(threadId: string): ThreadAttachmentsState {
  const { results, status, loadMore } = usePaginatedQuery(
    api.messages.listAttachmentsPage,
    { threadId: threadId as Id<"threads"> },
    { initialNumItems: ATTACHMENT_PAGE },
  );
  const attachments = useMemo(
    () => mergeAttachments(results as RawAttachment[]),
    [results],
  );
  return {
    attachments,
    ...olderFilesState(status),
    loadOlder: () => loadMore(ATTACHMENT_PAGE),
  };
}
