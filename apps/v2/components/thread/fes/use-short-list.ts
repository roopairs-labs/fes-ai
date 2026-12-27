"use client";

import { useState } from "react";

import { selectMapCompany } from "@/lib/fes-map-selection";

/** Rows a results list shows before "Show all". */
const COLLAPSED_COUNT = 6;

/* How much of a results list is showing, shared by the FES Directory and
   public locator lists. "Show all" opens it, and so does picking a company
   further down on the map. Clearing that company leaves the list open, so
   the chat doesn't jump. "Show fewer" clears a company it would hide. */
export function useShortList<Row>(rows: Row[], selectedIndex: number) {
  const [open, setOpen] = useState(false);
  const pickedBelow = selectedIndex >= COLLAPSED_COUNT;
  if (pickedBelow && !open) setOpen(true);

  return {
    open,
    shown: open ? rows : rows.slice(0, COLLAPSED_COUNT),
    canFold: rows.length > COLLAPSED_COUNT,
    toggle() {
      if (open && pickedBelow) selectMapCompany(null);
      setOpen(!open);
    },
  };
}
