"use client";

import { useEffect, useSyncExternalStore } from "react";

import { writeCacheWhenIdle } from "@/lib/idle-storage";

/* Whether a key row had a key that could be paused last time, so it keeps its
   room while the answer is on its way. The row mounts after the page does, so
   this is read as it renders: a frame without the room is a jump. */

const subscribe = () => () => {};

function readCache(cacheKey: string): boolean {
  try {
    return localStorage.getItem(cacheKey) === "true";
  } catch {
    // private mode etc. — the row just takes its room when the answer comes
    return false;
  }
}

export function useRoomForPause(provider: string, pausable: boolean | undefined): boolean {
  const cacheKey = `model-key-pausable-${provider}`;
  const cached = useSyncExternalStore(subscribe, () => readCache(cacheKey), () => false);

  useEffect(() => {
    if (pausable !== undefined) writeCacheWhenIdle(cacheKey, () => pausable);
  }, [cacheKey, pausable]);

  return pausable ?? cached;
}
