"use client";

import { useSyncExternalStore } from "react";

/* The one line the model menu shows after it had to move off a model the person
   can't use. One value for the whole app, gone at the next pick. */

let notice: string | null = null;
const listeners = new Set<() => void>();

export function setModelNotice(next: string | null) {
  if (notice === next) return;
  notice = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useModelNotice(): string | null {
  return useSyncExternalStore(subscribe, () => notice, () => null);
}
