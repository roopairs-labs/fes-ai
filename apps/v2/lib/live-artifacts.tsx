"use client";

import { createContext, useContext, useState, type ReactNode } from "react";
import { api } from "@whirl/backend/convex/_generated/api";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";

import { useQueryResult } from "./use-optional-query";

/* Live bodies for the artifacts a message phase points at. The cards and
   the side panel read the same reactive rows, so a streaming document
   fills in everywhere at once. /debug injects canned rows through the
   fixture provider instead — the hooks never touch Convex there. */

export type LiveDocument = {
  title: string;
  content: string;
  format?: "markdown" | "code";
  fileName?: string;
  language?: string;
  status?: "streaming" | "complete";
  /** Later than before after every change to the finished text. */
  updatedAt?: number;
  /** Public share token; powers {site}/doc/{shortId}. Absent only on
   * legacy rows until the panel mints one (ensureDocumentShareId). Null
   * when the document can't have a link (incognito chat): no Copy link,
   * no mint. */
  shortId?: string | null;
};

/** A binding the artifact declared, as the card's "reads from" chrome needs it. */
export type LiveArtifactBinding = {
  id: string;
  integration: string;
  tool: string;
  label?: string;
};

export type LiveHtmlArtifact = {
  kind: "inline" | "full";
  /** Absent on every artifact written before react artifacts existed. */
  runtime?: "html" | "react";
  title: string;
  content: string;
  status: "streaming" | "pending" | "generating" | "complete" | "failed";
  error?: string;
  /** Read-only integration data this artifact pulls in. React artifacts only;
   *  any artifact carrying one is not publicly shareable. */
  bindings?: LiveArtifactBinding[];
  /** Served without its body because it reads live data and this viewer isn't
   *  its owner (a shared transcript). The card renders an explanation. */
  dataLocked?: boolean;
  /** Public share token (5 chars); powers {site}/visual/{shortId}. Null
   *  when it can't have a link (incognito chat): open the local copy. */
  shortId?: string | null;
};

/** Whether an artifact reads live integration data — which is also what makes
 *  it private, so the share and export affordances have to agree with it. */
export function readsLiveData(
  artifact: LiveHtmlArtifact | null | undefined,
): boolean {
  return (artifact?.bindings?.length ?? 0) > 0;
}

export type FixtureArtifacts = {
  documents: Record<string, LiveDocument>;
  html: Record<string, LiveHtmlArtifact>;
};

const FixtureContext = createContext<FixtureArtifacts | null>(null);

/** Canned artifact rows for /debug — inside it, the live hooks resolve
 * from these instead of querying Convex with fake ids. */
export function FixtureArtifactsProvider({
  value,
  children,
}: {
  value: FixtureArtifacts;
  children: ReactNode;
}) {
  return (
    <FixtureContext.Provider value={value}>{children}</FixtureContext.Provider>
  );
}

/** Whether artifact bodies come from canned fixtures (/debug) — mirrors a
 * share page's read-only posture: no saving edits back, no add-to-chat. */
export function useIsFixtureArtifacts(): boolean {
  return useContext(FixtureContext) !== null;
}

type LiveRow<Row> = {
  /** `undefined` while loading, `null` if missing. */
  data: Row | null | undefined;
  /** It can't be read right now. What had loaded before stays in `data`, so an
   *  open editor or page doesn't go away with it. */
  failed: boolean;
};

/** The live `documents` row. */
export function useLiveDocument(documentId: string | undefined): LiveRow<LiveDocument> {
  const fixtures = useContext(FixtureContext);
  const read = useQueryResult(
    api.documents.getDocument,
    !fixtures && documentId
      ? { documentId: documentId as Id<"documents"> }
      : "skip",
    "Document",
  );
  const kept = useKeptRow<LiveDocument>(documentId, read);
  if (!fixtures) return kept;
  return { data: documentId ? (fixtures.documents[documentId] ?? null) : undefined, failed: false };
}

/** The live `htmlArtifacts` row. */
export function useLiveHtmlArtifact(htmlId: string | undefined): LiveRow<LiveHtmlArtifact> {
  const fixtures = useContext(FixtureContext);
  const read = useQueryResult(
    api.html.getHtmlArtifact,
    // sandboxedPreview: this client opens tokenless visuals only in the
    // sandboxed wrapper, so the server may send them (html:getHtmlArtifact).
    !fixtures && htmlId
      ? { htmlId: htmlId as Id<"htmlArtifacts">, sandboxedPreview: true }
      : "skip",
    "Visualization",
  );
  const kept = useKeptRow<LiveHtmlArtifact>(htmlId, read);
  if (!fixtures) return kept;
  return { data: htmlId ? (fixtures.html[htmlId] ?? null) : undefined, failed: false };
}

function useKeptRow<Row>(id: string | undefined, { data, failed }: LiveRow<Row>): LiveRow<Row> {
  const [last, setLast] = useState({ id, data });
  if (last.id !== id || (data !== undefined && last.data !== data)) setLast({ id, data });
  return { data: data === undefined && last.id === id ? last.data : data, failed };
}
