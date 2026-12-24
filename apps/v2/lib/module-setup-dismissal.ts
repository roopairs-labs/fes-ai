"use client";

import { useSyncExternalStore } from "react";

/* "Not now" on the home chat's sidebar setup, remembered per signed-in user
   and workspace on this device, so the offer doesn't come back every visit
   and two teammates sharing a computer never dismiss it for each other. It
   only hides the offer: nothing is saved to the server and navigation stays
   as it was. Settings still has the same choice. */

const PREFIX = "module-setup-dismissed:";
const CHANGE_EVENT = "fes:module-setup-dismissed";

/** The storage key for one person in one workspace, or null when either is
 *  unknown (then there's nothing to offer). Ids only, never an email. */
export function dismissalKey(userId: string | null | undefined, workspaceId: string | null): string | null {
  return userId && workspaceId ? `${PREFIX}${userId}:${workspaceId}` : null;
}

/* Holds a dismissal for this visit when storage refuses the write. Bounded:
   a tab only ever sees a handful of user and workspace pairs. */
const hiddenThisVisit = new Set<string>();
const MAX_HIDDEN = 20;

function read(key: string): boolean {
  if (hiddenThisVisit.has(key)) return true;
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

function subscribe(onChange: () => void) {
  const onStorage = (event: StorageEvent) => {
    if (event.key?.startsWith(PREFIX)) onChange();
  };
  window.addEventListener(CHANGE_EVENT, onChange);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(CHANGE_EVENT, onChange);
    window.removeEventListener("storage", onStorage);
  };
}

export function useModuleSetupDismissed(key: string | null) {
  /* No key reads as dismissed, and so does the server snapshot, so nothing
     pops in at hydration or for an unknown user. */
  const dismissed = useSyncExternalStore(
    subscribe,
    () => (key ? read(key) : true),
    () => true,
  );

  const dismiss = () => {
    if (!key) return;
    try {
      localStorage.setItem(key, "1");
    } catch {
      if (hiddenThisVisit.size >= MAX_HIDDEN) hiddenThisVisit.clear();
      hiddenThisVisit.add(key);
    }
    window.dispatchEvent(new Event(CHANGE_EVENT));
  };

  return [dismissed, dismiss] as const;
}
