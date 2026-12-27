"use client";

import { useCallback, useEffect, useRef, useState } from "react";

const SAVE_DELAY_MS = 600;
/* The earliest sign of leaving that each browser gives. By `pagehide` a
   WebSocket message can be dropped, and iPhones have no `beforeunload`. */
const LEAVING = ["focusout", "beforeunload", "pagehide"];

/**
 * Saves text as the person types, a moment after the last key. Leaving the
 * editor or the page sends whatever is still waiting.
 *
 * A failed save is kept: `failed` is true until `retry` or the next edit gets
 * through. `onLost` runs when a save fails after the editor is gone, with
 * nowhere left to show `failed`. Both callbacks must be stable.
 */
export function useAutosave(
  save: (text: string) => Promise<unknown>,
  onLost: () => void,
) {
  const [failed, setFailed] = useState(false);
  const [saves, setSaves] = useState(0);
  /* Typed, and not yet confirmed by the server. */
  const unsaved = useRef<string | null>(null);
  /** Counts edits: going back to an earlier text is still a newer edit. */
  const edits = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sending = useRef(false);
  const open = useRef(false);

  const send = useCallback(() => {
    const typedSince = timer.current !== null;
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const text = unsaved.current;
    if (text === null || (sending.current && !typedSince)) return;
    sending.current = true;
    const sent = edits.current;
    const settle = (didFail: boolean) => {
      /* A newer edit has taken over, and its own save will answer for it. */
      if (edits.current !== sent) return;
      sending.current = false;
      if (!didFail) unsaved.current = null;
      if (!open.current) {
        if (didFail) onLost();
        return;
      }
      setFailed(didFail);
      if (!didFail) setSaves((count) => count + 1);
    };
    save(text).then(
      () => settle(false),
      () => settle(true),
    );
  }, [save, onLost]);

  useEffect(() => {
    open.current = true;
    for (const leaving of LEAVING) window.addEventListener(leaving, send);
    return () => {
      open.current = false;
      for (const leaving of LEAVING) window.removeEventListener(leaving, send);
      send();
    };
  }, [send]);

  /** `saved` is the text the server has, so an edit that changes nothing sends nothing. */
  const change = useCallback(
    (text: string, saved: string) => {
      if (text === saved && unsaved.current === null) return;
      edits.current += 1;
      unsaved.current = text;
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(send, SAVE_DELAY_MS);
    },
    [send],
  );

  const hasUnsaved = useCallback(() => unsaved.current !== null, []);

  const retry = useCallback(() => {
    setFailed(false);
    send();
  }, [send]);

  return { change, hasUnsaved, saves, failed, retry };
}
