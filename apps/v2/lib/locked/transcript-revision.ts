"use client";

import { useQuery } from "convex/react";
import { api } from "@whirl/backend/convex/_generated/api";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";

/* This tab's copy of each locked thread's transcript revision
   (threads.transcriptRevision): what it has seen, so an edit or retry can
   tell the server "this is the transcript I am acting on". The server moves
   the revision on every transcript write and refuses a mismatch.

   Two sources, both safe to take:
   - A transcript snapshot the tab has finished opening (decrypting): the
     revision is read in the same Convex snapshot as those rows, and is
     taken only once every row in it is open on screen
     (openTranscriptSnapshot). While a newer snapshot is still decrypting,
     the tab keeps acting on the previous one's revision, so a retry or
     edit made then names the older revision and is refused if anything
     changed. The revision only grows, so the larger value wins.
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

/**
 * Open one transcript snapshot (the rows and the revision delivered with
 * them) and only then record that revision as seen. Returns null when the
 * caller moved on to a newer snapshot meanwhile (nothing recorded).
 */
export async function openTranscriptSnapshot<Row>({
  threadId,
  rows,
  revision,
  openRow,
  isCurrent,
}: {
  threadId: string;
  rows: Row[];
  /** Delivered with `rows`; undefined while the revision query loads. */
  revision: number | null | undefined;
  openRow: (row: Row) => Promise<Row>;
  isCurrent: () => boolean;
}): Promise<Row[] | null> {
  const opened = await Promise.all(rows.map(openRow));
  if (!isCurrent()) return null;
  if (typeof revision === "number") observeRevision(threadId, revision);
  return opened;
}

/** Test seam. */
export function resetKnownRevisions(): void {
  known.clear();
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
