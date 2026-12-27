"use client";

import { useState } from "react";

/** Counts openings: a new number each time something opens, or something else
 *  opens in its place. Closing keeps the number. As a dialog's `key` it starts
 *  every opening fresh, and nothing an earlier one was still waiting for can
 *  change what is on screen. */
export function useOpening(id: string | null): number {
  const [last, setLast] = useState({ id, opening: 0 });
  if (id === last.id) return last.opening;
  const opening = id === null ? last.opening : last.opening + 1;
  setLast({ id, opening });
  return opening;
}
