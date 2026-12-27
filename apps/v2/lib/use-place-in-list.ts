"use client";

import { useLayoutEffect, useRef, type SyntheticEvent } from "react";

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

  useLayoutEffect(() => {
    if (!last.current) return;
    const rows = rowsIn(list.current);
    const index = rows.indexOf(last.current.row);
    if (index >= 0) {
      last.current.index = index;
      return;
    }
    const next = rows[Math.min(last.current.index, rows.length - 1)];
    last.current = null;
    if (document.activeElement === document.body) next?.focus();
  });

  /* Presses count too, because Safari doesn't focus a button you click. */
  return { ref: list, onFocus: remember, onClick: remember };
}
