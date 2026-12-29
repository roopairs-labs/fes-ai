"use client";

import { useEffect, useState } from "react";

/* The longest a browser's timer can wait. */
const LONGEST_MS = 2 ** 31 - 1;

/** How long until `until`, looked at again every `everyMs`, or only once it is
 *  there if left out. No timer is left once it has passed. */
export function useTimeLeft(until: number, everyMs = LONGEST_MS): number {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (now >= until) return;
    /* At once if it passed since the last look. */
    const wait = Math.max(0, Math.min(until - Date.now(), everyMs, LONGEST_MS));
    const timer = setTimeout(() => setNow(Date.now()), wait);
    return () => clearTimeout(timer);
  }, [until, everyMs, now]);

  return Math.max(0, until - now);
}
