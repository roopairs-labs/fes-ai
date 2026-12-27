"use client";

import { useSyncExternalStore } from "react";

import { DOCUMENT_PANEL_MIN_WIDTH } from "./document-panel";

/* The row the chat and the side panel share. The panel gives up its own width
   before the chat gets too narrow to read. When both don't fit, it takes the
   chat's place, as it does on a phone. */

/** The least width the chat keeps beside the panel. */
export const CHAT_MIN_WIDTH = 360;

/** How wide the panel may be beside the chat in a row this wide, or null when
 *  the two don't fit. */
export function widestBesideChat(row: number): number | null {
  const left = row - CHAT_MIN_WIDTH;
  return left < DOCUMENT_PANEL_MIN_WIDTH ? null : left;
}

let rowWidth = 0;
const listeners = new Set<() => void>();

/** Follows the row's width until the returned cleanup runs. */
export function watchPanelRow(row: HTMLElement): () => void {
  const measure = () => {
    if (row.clientWidth === rowWidth) return;
    rowWidth = row.clientWidth;
    for (const listener of listeners) listener();
  };
  measure();
  const observer = new ResizeObserver(measure);
  observer.observe(row);
  return () => observer.disconnect();
}

/** Whether a panel opened now would hide the chat. On a phone it always does. */
export function panelCoversChat(): boolean {
  return !window.matchMedia("(min-width: 768px)").matches || widestBesideChat(rowWidth) === null;
}

/** Whether someone is in the sidebar or in a dialog. The panel leaves the
 *  focus there, both when it opens over the chat and when it closes. */
export function isFocusOutside(row: Element | null | undefined): boolean {
  const focused = document.activeElement;
  return focused !== document.body && !row?.contains(focused);
}

function subscribe(onChange: () => void) {
  listeners.add(onChange);
  return () => listeners.delete(onChange);
}

export function usePanelRowWidth(): number {
  return useSyncExternalStore(
    subscribe,
    () => rowWidth,
    () => 0,
  );
}

export function usePanelCoversChat(): boolean {
  return useSyncExternalStore(subscribe, panelCoversChat, () => false);
}
