"use client";

import { useEffect, type RefObject } from "react";

import { overlayOpen } from "@/lib/open-overlay";

/** Moves the cursor out of a box in `pane`, if it's in one. */
function leaveTextBox(pane: HTMLElement | null): boolean {
  const active = document.activeElement;
  if (
    !pane?.contains(active) ||
    !(active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement)
  )
    return false;
  active.blur();
  return true;
}

/** While a page is `open`, Escape leaves the box you're typing in, and from
 *  anywhere else backs out to chats. It does nothing while a dialog or menu is
 *  up, which owns the key, or when a form with its own Save button, marked
 *  `data-unsaved`, would lose what's in it. */
export function useEscapeToLeave(
  open: boolean,
  pane: RefObject<HTMLElement | null>,
  leave: () => void,
): void {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      if (event.defaultPrevented || overlayOpen()) return;
      if (leaveTextBox(pane.current)) return;
      if (!pane.current?.querySelector("[data-unsaved]")) leave();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, pane, leave]);
}
