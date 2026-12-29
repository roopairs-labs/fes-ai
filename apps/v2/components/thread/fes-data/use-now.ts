"use client";

import { useEffect, useState } from "react";

/** How often to look again, so a laptop that slept catches up within a minute. */
const RECHECK_MS = 60_000;

/** The time, moved on when the next of `moments` passes. A tab stays open for
 *  hours, and a price must stop reading as current on its own. */
export function useNow(moments: (string | null)[]): number {
  const [now, setNow] = useState(() => Date.now());
  const waiting = moments.map((moment) => (moment ? Date.parse(moment) : 0)).filter((at) => at > now);
  const next = waiting.length > 0 ? Math.min(...waiting) : null;

  useEffect(() => {
    if (next === null) return;
    const delay = Math.min(Math.max(next - Date.now(), 0), RECHECK_MS);
    const timer = setTimeout(() => setNow(Date.now()), delay);
    return () => clearTimeout(timer);
  }, [next, now]);

  return now;
}
