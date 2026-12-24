"use client";

import { useSyncExternalStore } from "react";

/* The chat composer's draft text, as a tiny module-level store (mirrors
   lib/artifact-panel.ts).

   It lives out here so a keystroke re-renders the pill and nothing else.
   Held as React state on the chat face, every character reconciled the
   whole transcript behind the composer (and re-measured the dock's layout
   projection), so typing got slower the longer the conversation ran. The
   writers (suggestion cards, the marketing prefill, quoted selections,
   clearing on send) only ever push text in, so none of them subscribe.

   A locked chat's draft is plaintext the user meant only for that chat, so
   it is held apart: while a locked scope is set (one user, one chat, one
   unlock), reads and writes go to a separate slot, and that slot is wiped
   whenever the scope changes (leaving the chat, a relock, signing out, the
   chat face unmounting). The one carry-over is text typed in a locked chat
   before it was unlocked, into that chat's first unlock. The ordinary
   draft is untouched by all of this. */

/** One locked session: who, which chat, which unlock (null: not unlocked). */
export type LockedDraftScope = {
  userId: string;
  threadId: string;
  session: number | null;
};

let plainDraft = "";
/* Moves on every write to the ordinary draft, so a send that lands late can
   tell whether the user has typed since. */
let plainVersion = 0;
let scope: LockedDraftScope | null = null;
let lockedDraft = "";
/* The locked slot's counterpart: moves on every write to it and on every
   scope change (leaving, relocking, a new unlock). */
let lockedVersion = 0;
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

export function getComposerDraft(): string {
  return scope ? lockedDraft : plainDraft;
}

/** Replace the draft, or patch it (the quote writers append to it). */
export function setComposerDraft(
  next: string | ((current: string) => string),
): void {
  const current = getComposerDraft();
  const value = typeof next === "function" ? next(current) : next;
  if (value === current) return;
  if (scope) {
    lockedDraft = value;
    lockedVersion += 1;
  } else {
    plainDraft = value;
    plainVersion += 1;
  }
  notify();
}

/** The ordinary draft's version right now, or null while the composer is in
 *  a locked chat (a plain send is never started from there). */
export function plainDraftVersion(): number | null {
  return scope ? null : plainVersion;
}

/**
 * Clear the ordinary draft after its send landed, but only that slot and
 * only if nothing was typed into it since the send started. A send that
 * finishes after the user moved to a locked chat never touches the locked
 * slot, and a newer ordinary draft is never erased.
 */
export function clearSentPlainDraft(versionAtSend: number | null): void {
  if (versionAtSend === null || plainVersion !== versionAtSend) return;
  if (plainDraft === "") return;
  plainDraft = "";
  plainVersion += 1;
  if (!scope) notify();
}

/**
 * The composer's identity: "plain" for every ordinary chat (its state
 * carries between them as before), and one key per locked session, so the
 * composer remounts on entering or leaving a locked chat, a relock, an
 * unlock and a sign-out. Everything it holds that isn't the draft (a
 * pending big paste, picked attachments) goes with the old instance.
 */
export function composerInstanceKey(next: LockedDraftScope | null): string {
  if (!next) return "plain";
  return `locked:${next.userId}:${next.threadId}:${next.session ?? "closed"}`;
}

function sameScope(a: LockedDraftScope | null, b: LockedDraftScope | null) {
  if (a === null || b === null) return a === b;
  return a.userId === b.userId && a.threadId === b.threadId && a.session === b.session;
}

/** Which locked session the composer is in, or null for an ordinary chat. */
export function setComposerDraftScope(next: LockedDraftScope | null): void {
  if (sameScope(scope, next)) return;
  const unlockingSameChat =
    scope !== null &&
    next !== null &&
    scope.session === null &&
    next.session !== null &&
    scope.userId === next.userId &&
    scope.threadId === next.threadId;
  scope = next;
  lockedVersion += 1;
  if (!unlockingSameChat) lockedDraft = "";
  notify();
}

export function getComposerDraftScope(): LockedDraftScope | null {
  return scope;
}

/**
 * Write the locked draft only if the composer is still in that exact locked
 * session (a send that fails after the user moved on writes nothing).
 */
export function setLockedComposerDraft(
  expected: LockedDraftScope,
  next: (current: string) => string,
): void {
  if (!sameScope(scope, expected)) return;
  setComposerDraft(next);
}

/** Which draft a send came from and its version at that moment: the
 *  locked session (null for the ordinary draft) and that slot's version. */
export type DraftCapture = Readonly<{
  scope: LockedDraftScope | null;
  version: number;
  /** The page Send was pressed on (null outside a browser). */
  path: string | null;
  /** Whether the text sent is the draft itself. A question answer or a
   *  starter chip sends other text: it still names the session and page,
   *  but never clears the draft. */
  fromDraft: boolean;
}>;

/** The page the user is on right now, or null outside a browser. */
export function currentPath(): string | null {
  return typeof window === "undefined" ? null : window.location.pathname;
}

/**
 * Taken synchronously as Send or Queue is pressed, together with the text,
 * before anything is awaited (Composer captureDraft). Later, a send can
 * tell whether the user typed since, or moved to another unlock.
 */
export function captureComposerDraft(
  options: { fromDraft?: boolean } = {},
): DraftCapture {
  const path = currentPath();
  const fromDraft = options.fromDraft ?? true;
  return Object.freeze(
    scope
      ? { scope: { ...scope }, version: lockedVersion, path, fromDraft }
      : { scope: null, version: plainVersion, path, fromDraft },
  );
}

/**
 * Clear the draft a send came from, once it landed: only that slot, only
 * while the composer is still in that exact locked session (for a locked
 * send), and only if nothing was typed into it since Send was pressed. A
 * newer edit is never erased.
 */
export function clearSentDraft(capture: DraftCapture): void {
  if (!capture.fromDraft) return;
  if (capture.scope === null) {
    clearSentPlainDraft(capture.version);
    return;
  }
  if (!sameScope(scope, capture.scope) || lockedVersion !== capture.version) return;
  if (lockedDraft === "") return;
  lockedDraft = "";
  lockedVersion += 1;
  notify();
}

/** Whether a value handed back by the composer is a DraftCapture. */
export function isDraftCapture(value: unknown): value is DraftCapture {
  if (typeof value !== "object" || value === null) return false;
  const v = value as {
    scope?: unknown;
    version?: unknown;
    path?: unknown;
    fromDraft?: unknown;
  };
  return (
    typeof v.version === "number" &&
    typeof v.fromDraft === "boolean" &&
    (v.scope === null || typeof v.scope === "object") &&
    (v.path === null || typeof v.path === "string")
  );
}

function subscribe(onChange: () => void) {
  listeners.add(onChange);
  return () => {
    listeners.delete(onChange);
  };
}

/** Subscribe to the draft: the composer face, and nothing above it. */
export function useComposerDraft(): string {
  return useSyncExternalStore(subscribe, getComposerDraft, getComposerDraft);
}
