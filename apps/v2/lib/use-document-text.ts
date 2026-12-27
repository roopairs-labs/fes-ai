"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useAutosave } from "./use-autosave";

/**
 * The text a document's editor shows, and the saving of what is typed into it.
 *
 * The server's copy is shown on load, on every streaming tick, and when FES AI
 * revises the document. It never replaces typing that is still being saved:
 * the server answers for an earlier moment, so letters typed since would go.
 * Typing that failed to save never replaces a newer copy either, until the
 * person says which of the two to keep (`outdated`).
 */
export function useDocumentText({
  content,
  streaming,
  save,
  onLost,
}: {
  /** The server's copy, or undefined while it loads. */
  content: string | undefined;
  streaming: boolean;
  save: (text: string) => Promise<unknown>;
  onLost: () => void;
}) {
  /** The server's copy the editor last agreed with. */
  const serverText = useRef("");
  const saveText = useCallback(
    async (next: string) => {
      await save(next);
      serverText.current = next;
    },
    [save],
  );
  const { change, hasUnsaved, settled, failed, outdated, saving, retry, discard } =
    useAutosave(saveText, onLost, content);
  const [text, setText] = useState<string | null>(null);
  /* Goes up with each FES AI revision. One that undoes what the person typed
     brings back the text the editor was given last, so `text` alone wouldn't
     show it. */
  const [revision, setRevision] = useState(0);
  /* Tells the editor to flash the changed region on the *next* swap. On
     only for genuine FES AI revisions, never during streaming or the swap
     that lands the final body. */
  const [highlightEdits, setHighlightEdits] = useState(false);
  const lastTyped = useRef<string | null>(null);
  const wasStreaming = useRef(false);

  useEffect(() => {
    if (content === undefined) return;
    if (text === null) {
      setText(content);
      serverText.current = content;
      wasStreaming.current = streaming;
      return;
    }
    const justFinishedStreaming = wasStreaming.current && !streaming;
    wasStreaming.current = streaming;
    if (content === serverText.current) return;
    if (streaming) {
      /* Mirror the body as it streams in; no flash, follow the tail. */
      serverText.current = content;
      setHighlightEdits(false);
      setText(content);
      return;
    }
    /* Looked at again once that typing is saved or given up (`settled`). */
    if (hasUnsaved()) return;
    serverText.current = content;
    if (content === lastTyped.current) return;
    /* FES AI revised it, so show that and flash the changed region, unless
       this swap is just the stream settling. */
    lastTyped.current = null;
    setHighlightEdits(!justFinishedStreaming);
    setText(content);
    setRevision((count) => count + 1);
  }, [content, text, streaming, hasUnsaved, settled]);

  const edit = (next: string) => {
    lastTyped.current = next;
    change(next, serverText.current);
  };

  return {
    text,
    setText,
    revision,
    highlightEdits,
    edit,
    failed,
    outdated,
    saving,
    retry,
    showNewer: discard,
  };
}
