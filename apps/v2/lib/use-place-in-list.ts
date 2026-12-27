"use client";

import { useEffect, useRef, type SyntheticEvent } from "react";

/** How long after a row has gone the focus moves. The Orca screen reader says
 *  nothing about a focus that moved while it was still taking in the change. */
export const MOVE_AFTER_MS = 150;

const rowsIn = (list: HTMLElement | null) => Array.from((list?.children ?? []) as Iterable<HTMLElement>);

/** Keeps someone's place in a list whose rows go away once dealt with. When
 *  the row they were in goes, the one that took its place gets the focus.
 *  Spread the result on the element around the rows, and give each row, and
 *  whatever is shown when none is left, tabIndex={-1}. */
export function usePlaceInList<List extends HTMLElement>() {
  const list = useRef<List>(null);
  const last = useRef<{ row: HTMLElement; index: number } | null>(null);

  const remember = ({ target }: SyntheticEvent) => {
    const rows = rowsIn(list.current);
    const index = rows.findIndex((row) => row.contains(target as Node));
    last.current = index < 0 ? null : { row: rows[index], index };
  };

  useEffect(() => {
    const place = last.current;
    if (!place) return;
    const index = rowsIn(list.current).indexOf(place.row);
    if (index >= 0) {
      place.index = index;
      return;
    }
    const id = setTimeout(() => {
      if (last.current === place) last.current = null;
      if (document.activeElement !== document.body) return;
      const rows = rowsIn(list.current);
      rows[Math.min(place.index, rows.length - 1)]?.focus();
    }, MOVE_AFTER_MS);
    return () => clearTimeout(id);
  });

  /* Presses count too, because Safari doesn't focus a button you click. */
  return { ref: list, onFocus: remember, onClick: remember };
}
