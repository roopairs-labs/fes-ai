"use client";

import { useState } from "react";

/** Goes up by one each time `value` changes. Use it as the key of something
 *  inside AnimatePresence, so that what comes back is a new element: Motion 12
 *  can bring the old one back invisible when it returns before it has left
 *  the page. */
export function useTurn(value: string | boolean): number {
  const [latest, setLatest] = useState({ value, turn: 0 });
  if (latest.value !== value) setLatest({ value, turn: latest.turn + 1 });
  return latest.turn;
}
