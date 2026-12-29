"use client";

import { useLayoutEffect, useRef, type FocusEvent } from "react";

/** The first thing in a row that can be worked: what comes next in its state. */
export const firstControl = (row: Element | null) =>
  row?.querySelector<HTMLElement>("input, button, a[href]") ?? null;

/* A row's buttons come and go with its state, also when the change was made in
   another tab. When the one with the keyboard's focus goes, the focus moves to
   what is there instead of back to the top of the page. */
export function useKeepFocus(state: string) {
  const row = useRef<HTMLDivElement>(null);
  const held = useRef<Element | null>(null);

  useLayoutEffect(() => {
    if (!held.current || held.current.isConnected) return;
    if (document.activeElement !== document.body) return;
    firstControl(row.current)?.focus({ preventScroll: true });
  }, [state]);

  return {
    ref: row,
    onFocus: (event: FocusEvent) => {
      held.current = event.target;
    },
  };
}
