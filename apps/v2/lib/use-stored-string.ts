"use client";

import { useSyncExternalStore } from "react";

const neverChanges = () => () => {};

/** What localStorage holds under `key`, read again on every render. Null
 *  during SSR and hydration, so the markup matches, and in the first paint
 *  after them. A string, so React compares it by value. */
export function useStoredString(key: string | null): string | null {
  return useSyncExternalStore(
    neverChanges,
    () => {
      if (!key) return null;
      try {
        return localStorage.getItem(key);
      } catch {
        return null; // private mode etc.
      }
    },
    () => null,
  );
}
