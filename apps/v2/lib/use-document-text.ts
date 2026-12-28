"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import { DocumentSync, type SaveDocument, type ServerCopy, type Surface } from "./document-sync";

/* The earliest sign of leaving that each browser gives. By `pagehide` a
   WebSocket message can be dropped, and iPhones have no `beforeunload`. */
const LEAVING_PAGE = ["beforeunload", "pagehide"];

/* The documents that are open, and closed ones with something typed that
   couldn't be saved. Opened again, one of those goes on where it was. */
const documents = new Map<string, DocumentSync>();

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
  /** What the editor opens with, and follows while FES AI writes. After that
   *  the editor has the text, and gets changes in place. */
  const [text, setText] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [bothKept, setBothKept] = useState(false);
  const [sync] = useState(() => documents.get(documentId) ?? new DocumentSync(save));

  useEffect(() => {
    const forgetIfDone = () => {
      if (sync.isDone && documents.get(documentId) === sync) documents.delete(documentId);
    };
    documents.set(documentId, sync);
    sync.open({
      onFailed: (failed) => {
        setFailed(failed);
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
  const isTypedIn = useRef(sync.isUnsent);
  const { text: serverText, version } = copy ?? {};
  useLayoutEffect(() => {
    if (serverText === undefined || version === undefined) return;
    const next = { text: serverText, version };
    if (isTypedIn.current && !streaming) {
      sync.receive(next);
      if (!sync.isAttached) setText(sync.current);
      return;
    }
    isTypedIn.current = !streaming;
    sync.start(next, { isWriting: streaming });
    if (streaming || !sync.isAttached) setText(serverText);
  }, [sync, serverText, version, streaming]);

  const connect = useCallback(
    (surface: Surface | null) => (surface ? sync.attach(surface) : sync.detach()),
    [sync],
  );
  const edit = useCallback((next: string) => sync.typed(next), [sync]);
  const retry = () => {
    setFailed(false);
    sync.flush();
  };

  return { text, setText, connect, edit, failed, retry, bothKept, dismissBothKept: () => setBothKept(false) };
}
