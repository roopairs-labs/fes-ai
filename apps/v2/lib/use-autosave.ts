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
 * through. If the server's copy has changed in the meantime the edit is also
 * `outdated`. Sending it would replace newer text, so it waits for the person
 * to choose `retry` or `discard`. `onLost` runs when an edit is dropped after
 * the editor is gone, with nowhere left to show `failed`. Both callbacks must
 * be stable.
 */
export function useAutosave(
  save: (text: string) => Promise<unknown>,
  onLost: () => void,
  /** The server's copy, or undefined while it loads. */
  server: string | undefined,
) {
  /** After a failed save, the server's copy that edit was made to. */
  const [failedOn, setFailedOn] = useState<string | null>(null);
  /** An edit is on its way. It can't be called back, so `discard` has to wait. */
  const [saving, setSaving] = useState(false);
  /** Goes up when nothing is unsaved any more. */
  const [settled, setSettled] = useState(0);
  /* Typed, and not yet confirmed by the server. */
  const unsaved = useRef<string | null>(null);
  const base = useRef("");
  /** Counts edits: going back to an earlier text is still a newer edit. */
  const edits = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** The edit on its way to the server, or 0. */
  const sending = useRef(0);
  const open = useRef(false);

  const failed = failedOn !== null;
  const outdated = failed && server !== undefined && server !== failedOn;
  const isOutdated = useRef(false);
  useEffect(() => {
    isOutdated.current = outdated;
  }, [outdated]);

  const send = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const text = unsaved.current;
    const edit = edits.current;
    if (text === null || sending.current === edit) return;
    sending.current = edit;
    setSaving(true);
    const settle = (didFail: boolean) => {
      if (sending.current === edit) {
        sending.current = 0;
        setSaving(false);
      }
      const newest = edits.current === edit;
      if (!didFail) {
        base.current = text;
        /* A failed edit typed since then was made to this text. */
        setFailedOn((on) => (newest || on === null ? null : text));
      }
      /* A newer edit has taken over, and its own save will answer for it. */
      if (!newest) return;
      if (!didFail) unsaved.current = null;
      if (!open.current) {
        if (didFail) onLost();
        return;
      }
      if (didFail) setFailedOn(base.current);
      else setSettled((count) => count + 1);
    };
    save(text).then(
      () => settle(false),
      () => settle(true),
    );
  }, [save, onLost]);

  const mustAsk = useCallback(
    () => isOutdated.current && sending.current !== edits.current,
    [],
  );
  const autosave = useCallback(() => {
    if (!mustAsk()) send();
  }, [mustAsk, send]);

  useEffect(() => {
    open.current = true;
    for (const leaving of LEAVING) window.addEventListener(leaving, autosave);
    return () => {
      open.current = false;
      for (const leaving of LEAVING) window.removeEventListener(leaving, autosave);
      if (mustAsk()) onLost();
      else send();
    };
  }, [autosave, mustAsk, send, onLost]);

  /** `saved` is the text the server has, so an edit that changes nothing sends nothing. */
  const change = useCallback(
    (text: string, saved: string) => {
      if (unsaved.current === null) {
        if (text === saved) return;
        base.current = saved;
      }
      edits.current += 1;
      unsaved.current = text;
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(autosave, SAVE_DELAY_MS);
    },
    [autosave],
  );

  const hasUnsaved = useCallback(() => unsaved.current !== null, []);

  const retry = useCallback(() => {
    setFailedOn(null);
    send();
  }, [send]);

  /** Gives the edit up for the server's copy. */
  const discard = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    edits.current += 1;
    unsaved.current = null;
    setFailedOn(null);
    setSettled((count) => count + 1);
  }, []);

  return { change, hasUnsaved, settled, failed, outdated, saving, retry, discard };
}
