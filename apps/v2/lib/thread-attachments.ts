"use client";

import { useEffect, useMemo, useState } from "react";
import { useConvex } from "convex/react";
import { api } from "@whirl/backend/convex/_generated/api";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";

import { useLoadedThreadMessages } from "./messages";
import {
  mergeAttachments,
  type RawAttachment,
  type ThreadAttachment,
} from "./paged-lists";

/* The Files pill's uploads for a thread, whatever the transcript has loaded.

   The live rows the thread view holds cover recent turns reactively. Older
   uploads come from one scan of messages:listAttachmentsPage when the
   thread opens: non-reactive (an old upload doesn't change) and bounded to
   ATTACHMENT_SCAN_PAGES pages of messages, so opening a thread never walks
   an unbounded history. */

export const ATTACHMENT_SCAN_PAGE = 100;
export const ATTACHMENT_SCAN_PAGES = 10;

export function useThreadAttachments(threadId: string): ThreadAttachment[] {
  const convex = useConvex();
  const loaded = useLoadedThreadMessages(threadId);
  const [scanned, setScanned] = useState<{
    threadId: string;
    attachments: RawAttachment[];
  } | null>(null);

  useEffect(() => {
    let live = true;
    void (async () => {
      const found: RawAttachment[] = [];
      let cursor: string | null = null;
      try {
        for (let page = 0; page < ATTACHMENT_SCAN_PAGES; page += 1) {
          const result: {
            page: RawAttachment[];
            isDone: boolean;
            continueCursor: string;
          } = await convex.query(api.messages.listAttachmentsPage, {
            threadId: threadId as Id<"threads">,
            paginationOpts: { numItems: ATTACHMENT_SCAN_PAGE, cursor },
          });
          found.push(...result.page);
          if (result.isDone) break;
          cursor = result.continueCursor;
        }
      } catch {
        /* A thread deleted mid-scan, or a dropped connection: the live rows
           still show what the transcript holds. */
      }
      if (live) setScanned({ threadId, attachments: found });
    })();
    return () => {
      live = false;
    };
  }, [convex, threadId]);

  return useMemo(() => {
    const fromLoaded = (loaded ?? []).flatMap(
      (message) => (message.attachments ?? []) as RawAttachment[],
    );
    const fromScan = scanned?.threadId === threadId ? scanned.attachments : [];
    return mergeAttachments(fromLoaded, fromScan);
  }, [loaded, scanned, threadId]);
}
