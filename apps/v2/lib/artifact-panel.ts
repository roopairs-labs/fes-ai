"use client";

import { useSyncExternalStore } from "react";
import type { FesToolOutput } from "@whirl/backend/convex/fes/schemas";

import type { FesMapView } from "@/components/thread/fes/map/map-view";

/* Which artifact (document, full HTML page, FES company profile, or the FES
   results map) the side panel is showing,
   plus its desktop fullscreen state, as a tiny module-level store (mirrors
   lib/toasts.ts) — the cards that open it and the panel that renders it
   live in different corners of the thread face. */

export type ArtifactPanelTarget =
  | { kind: "document"; documentId: string }
  | { kind: "html"; htmlId: string }
  /* A FES Directory company. `profile` is set when a get_company result
     opened it; otherwise the panel loads the profile by slug. */
  | {
      kind: "company";
      slug: string;
      profile?: FesToolOutput<"get_company">;
      /** The results map it was opened from, for the back button. */
      back?: FesMapView;
      /** The saved result it was opened from. */
      savedPhase?: string;
    }
  /* A pin for every Service Company in one FES search. */
  | { kind: "map"; view: FesMapView };

type PanelState = {
  target: ArtifactPanelTarget | null;
  /** Desktop only: the panel fills the content area and the chat hides.
   *  Reset whenever the panel closes. */
  fullscreen: boolean;
};

let state: PanelState = { target: null, fullscreen: false };
const listeners = new Set<() => void>();

/* Artifacts that already auto-opened once (or were opened deliberately) —
   a fresh create pops the panel so the user watches it being written, but
   only the first time; closing it mid-stream must stick. */
const autoOpened = new Set<string>();

/* How many open forms need the panel to stay as it is. Something that opened
   by itself would take away the profile a form belongs to, and on a phone it
   would cover the form. */
let holds = 0;

/** Keeps the panel as it is until the returned function is called. */
export function holdArtifactPanel(): () => void {
  let held = true;
  holds += 1;
  return () => {
    if (held) holds -= 1;
    held = false;
  };
}

/** Whether something new may open by itself. It gets one chance: what comes in
 *  while the panel is held stays in the chat, one click away. */
function mayOpenByItself(id: string): boolean {
  if (autoOpened.has(id)) return false;
  autoOpened.add(id);
  return holds === 0;
}

function set(next: PanelState) {
  state = next;
  for (const listener of listeners) listener();
}

export function openDocumentPanel(documentId: string) {
  autoOpened.add(documentId);
  set({ ...state, target: { kind: "document", documentId } });
}

export function openHtmlPanel(htmlId: string) {
  autoOpened.add(htmlId);
  set({ ...state, target: { kind: "html", htmlId } });
}

export function openCompanyPanel(
  slug: string,
  profile?: FesToolOutput<"get_company">,
  back?: FesMapView,
  savedPhase = back?.savedPhase,
) {
  set({ ...state, target: { kind: "company", slug, profile, back, savedPhase } });
}

export function openMapPanel(view: FesMapView) {
  autoOpened.add(view.id);
  set({ ...state, target: { kind: "map", view } });
}

/* A fresh search pops the map open once, on wide screens only (on a phone
   the panel covers the chat, so the list's Map button opens it instead).
   It never replaces a document or page someone is reading. */
export function autoOpenMapPanel(view: FesMapView) {
  if (!mayOpenByItself(view.id)) return;
  const current = state.target?.kind;
  if (current === "document" || current === "html") return;
  set({ ...state, target: { kind: "map", view } });
}

export function closeArtifactPanel() {
  if (state.target === null && !state.fullscreen) return;
  set({ target: null, fullscreen: false });
}

export function toggleArtifactFullscreen() {
  set({ ...state, fullscreen: !state.fullscreen });
}

export function autoOpenStreamingDocument(documentId: string) {
  if (mayOpenByItself(documentId)) openDocumentPanel(documentId);
}

export function autoOpenStreamingHtml(htmlId: string) {
  if (mayOpenByItself(htmlId)) openHtmlPanel(htmlId);
}

const CLOSED: PanelState = { target: null, fullscreen: false };

export function useArtifactPanel(): PanelState {
  return useSyncExternalStore(
    (onChange) => {
      listeners.add(onChange);
      return () => listeners.delete(onChange);
    },
    () => state,
    () => CLOSED,
  );
}
