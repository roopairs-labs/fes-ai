"use client";

import { useCallback, useEffect, useLayoutEffect, useState } from "react";

import { DocumentSync, type SaveDocument, type ServerCopy, type Surface } from "./document-sync";
import { documents } from "./unsaved-documents";

/* The earliest sign of leaving that each browser gives. By `pagehide` a
   WebSocket message can be dropped, and iPhones have no `beforeunload`. */
const LEAVING_PAGE = ["beforeunload", "pagehide"];

/**
 * The text a document's editor opens with, and the saving of what is typed
 * into it (lib/document-sync.ts). FES AI writes in the same document, and
 * neither its changes nor the person's are ever left out.
 *
 * `save`, `onUnsaved` and `onBothKept` must be stable. The last two are for
 * an editor that is already closed, with nowhere left to show it.
 */
export function useDocumentText({
  documentId,
  copy,
  streaming,
  save,
  onUnsaved,
  onBothKept,
}: {
  documentId: string;
  /** The server's copy, or undefined while it loads. */
  copy: ServerCopy | undefined;
  streaming: boolean;
  save: SaveDocument;
  onUnsaved: () => void;
  onBothKept: () => void;
}) {
  const [sync] = useState(() => documents.get(documentId) ?? new DocumentSync(save));
  /** What the editor opens with, and follows while FES AI writes. After that
   *  the editor has the text, and gets changes in place. A panel that's drawn
   *  again (the window narrowed) opens with what the last one had. */
  const [text, setText] = useState<string | null>(() => sync.current);
  const [failed, setFailed] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [bothKept, setBothKept] = useState(false);

  useEffect(() => {
    const forgetIfDone = () => {
      if (sync.isDone && documents.get(documentId) === sync) documents.delete(documentId);
    };
    documents.set(documentId, sync);
    sync.open({
      onFailed: (failed) => {
        setFailed(failed);
        setRetrying(false);
        forgetIfDone();
      },
      onBothKept: (isClosed) => (isClosed ? onBothKept() : setBothKept(true)),
      onUnsaved,
    });
    window.addEventListener("focusout", sync.flush);
    for (const leaving of LEAVING_PAGE) window.addEventListener(leaving, sync.leave);
    return () => {
      window.removeEventListener("focusout", sync.flush);
      for (const leaving of LEAVING_PAGE) window.removeEventListener(leaving, sync.leave);
      sync.close();
      forgetIfDone();
    };
  }, [sync, documentId, onUnsaved, onBothKept]);

  /* Before the browser can take another key: the editor opens for typing in
     the same update that brings the finished text. */
  const { text: serverText, version } = copy ?? {};
  useLayoutEffect(() => {
    if (serverText === undefined || version === undefined) return;
    const next = { text: serverText, version };
    if (sync.isTypedIn && !streaming) {
      sync.receive(next);
      if (!sync.isAttached) setText(sync.current);
      return;
    }
    sync.start(next, { isWriting: streaming });
    if (streaming || !sync.isAttached) setText(serverText);
  }, [sync, serverText, version, streaming]);

  const connect = useCallback(
    (surface: Surface | null) => (surface ? sync.attach(surface) : sync.detach()),
    [sync],
  );
  const edit = useCallback((next: string) => sync.typed(next), [sync]);
  /** It counts as failed until the server has it: someone who sees that gone
   *  may leave the page. */
  const retry = () => {
    sync.flush();
    setFailed(sync.isUnsent);
    setRetrying(sync.isUnsent);
  };

  return { text, setText, connect, edit, failed, retry, retrying, bothKept, dismissBothKept: () => setBothKept(false) };
}
