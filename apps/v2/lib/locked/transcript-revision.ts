"use client";

import { useEffect } from "react";
import { useQuery } from "convex/react";
import { api } from "@whirl/backend/convex/_generated/api";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";

/* This tab's copy of each locked thread's transcript revision
   (threads.transcriptRevision): what it has seen, so an edit or retry can
   tell the server "this is the transcript I am acting on". The server moves
   the revision on every transcript write and refuses a mismatch.

   Two sources, both safe to take:
   - The subscription, read in the same snapshot as the messages it
     belongs to, so the revision never runs ahead of what the tab shows.
     The revision only grows, so the larger value wins.
   - This tab's own writes, which hand back { before, after }. That is
     taken only when `before` is the revision this tab already had: if
     another tab wrote in between, the tab hasn't seen that write, and it
     waits for the subscription instead. */

export type RevisionStep = { before: number; after: number };

const known = new Map<string, number>();

export function knownRevision(threadId: string): number {
  return known.get(threadId) ?? 0;
}

/** The subscription delivered a revision (with the transcript it goes with). */
export function observeRevision(threadId: string, revision: number): void {
  if (revision > knownRevision(threadId)) known.set(threadId, revision);
}

/** One of this tab's own writes moved the revision. */
export function applyOwnWrite(threadId: string, step: RevisionStep | null | undefined): void {
  if (!step) return;
  if (knownRevision(threadId) === step.before) known.set(threadId, step.after);
}

/** Test seam. */
export function resetKnownRevisions(): void {
  known.clear();
}

/** Keep this tab's copy in step with the server while a locked thread is
 *  on screen. */
export function useTranscriptRevision(threadId: string | null | undefined): void {
  const revision = useQuery(
    api.lockedThreads.transcriptRevisionFor,
    threadId ? { threadId: threadId as Id<"threads"> } : "skip",
  );
  useEffect(() => {
    if (threadId && typeof revision === "number") observeRevision(threadId, revision);
  }, [threadId, revision]);
}
