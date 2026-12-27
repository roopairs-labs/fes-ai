"use client";

import { useSyncExternalStore } from "react";

/* Which Service Company is highlighted on the results map, shared by the
   chat list and the map panel (they live in different corners of the
   thread face). One value for the whole app: only one map shows at a time,
   so there is nothing to evict. `from` tells the other side whether to
   scroll a row into view or move the map. */

export type MapSelection = {
  viewId: string;
  slug: string;
  from: "list" | "map";
} | null;

let selection: MapSelection = null;
const listeners = new Set<() => void>();

export function selectMapCompany(next: MapSelection) {
  const same =
    selection?.viewId === next?.viewId &&
    selection?.slug === next?.slug &&
    selection?.from === next?.from;
  /* Picking the highlighted row again still counts: the map may have been
     moved since, and should go back to the pin. */
  if (same && next?.from !== "list") return;
  selection = next;
  for (const listener of listeners) listener();
}

/** The current pick. Each pick is its own object, so a new one means "picked again". */
export function mapSelection(): MapSelection {
  return selection;
}

export function useMapSelection(): MapSelection {
  return useSyncExternalStore(
    (onChange) => {
      listeners.add(onChange);
      return () => listeners.delete(onChange);
    },
    mapSelection,
    () => null,
  );
}

/** The highlighted slug for one map, or null. */
export function selectedSlugFor(current: MapSelection, viewId: string): string | null {
  return current?.viewId === viewId ? current.slug : null;
}
