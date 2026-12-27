"use client";

import { useSyncExternalStore } from "react";

/* What the clock says, for text and queries that go stale on their own. One
   timer for the whole app, however many components read it (the same shape
   as lib/page-visibility.ts). It ticks every minute instead of waiting out
   the time to the next change: a sleeping laptop pauses timers, so one set
   for hours ahead would fire hours late. */

const TICK_MS = 60_000;

const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;

function emit() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  timer ??= setInterval(emit, TICK_MS);
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    clearInterval(timer);
    timer = undefined;
  };
}

/** `read(now)`, checked again every minute. Only a changed answer renders,
 *  which is why it has to be a plain value like a day or a label. */
export function useClock<T extends string | number | boolean | null>(
  read: (now: number) => T,
): T {
  const snapshot = () => read(Date.now());
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
