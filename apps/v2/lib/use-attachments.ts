"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useAction, useMutation } from "convex/react";

import { api } from "@whirl/backend/convex/_generated/api";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";
import {
  getAttachmentType,
  makeAttachmentId,
  prepareAttachment,
  prepareDirectAttachment,
  type AttachmentUpload,
} from "@/lib/attachments";
import { showToast } from "@/lib/toasts";
import { AttachmentError, attachmentErrorText } from "@/lib/upload-errors";

/* Draft lifecycle for composer attachments, ported from v1's
   use-attachment-uploads: every picked file starts uploading immediately
   and tracks its own progress on a draft; send calls resolve() to wait
   out anything still in flight. Whether a draft is *acceptable* is not
   tracked here — that's model-relative and re-checked at render
   (attachmentRejectionReason). */

export type AttachmentDraft = {
  id: string;
  name: string;
  size: number;
  type: string;
  /** `reading` is the beat after a document's bytes land, while the backend
   *  turns it into Markdown. Only documents ever pass through it. */
  status: "uploading" | "reading" | "ready" | "error";
  /** Upload progress, 0..1. Sits at 1 once ready. */
  progress: number;
  /** Object URL for image previews — revoked on remove, clear and leaving. */
  previewUrl?: string;
  error?: string;
  upload?: AttachmentUpload;
};

/** One file on its way: `done` settles when it lands, fails or is stopped. */
type PendingUpload = { done: Promise<void>; controller: AbortController };

/** `work`, or a rejection the moment `signal` aborts. Some stages (reading a
 *  document) can't be cancelled, and nobody should wait for them. */
function untilStopped<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    work.then(resolve, reject);
  });
}

function freePreviews(drafts: AttachmentDraft[]) {
  for (const { previewUrl } of drafts) {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
  }
}

export function useAttachments({
  /* Locked chats have nowhere to upload to: their files go from this tab
     straight into the turn, so there's no storage round trip and no
     progress to report. See prepareDirectAttachment. */
  direct = false,
}: { direct?: boolean } = {}) {
  const generateUploadUrl = useMutation(
    api.messages.generateAttachmentUploadUrl,
  );
  const convertDocument = useAction(api.attachmentMarkdown.convert);
  const [drafts, setDrafts] = useState<AttachmentDraft[]>([]);
  /* The tray as of now, written ahead of the render: resolve() reads it right
     after its wait, even when the composer is gone by then. Beside it, the
     in-flight uploads it waits for, and whether it is waiting. */
  const draftsRef = useRef<AttachmentDraft[]>([]);
  const pendingRef = useRef(new Map<string, PendingUpload>());
  const sendingRef = useRef(false);

  const commit = useCallback(
    (updater: (prev: AttachmentDraft[]) => AttachmentDraft[]) => {
      draftsRef.current = updater(draftsRef.current);
      setDrafts(draftsRef.current);
    },
    [],
  );

  const patch = useCallback(
    (id: string, updates: Partial<AttachmentDraft>) => {
      commit((prev) =>
        prev.map((draft) =>
          draft.id === id ? { ...draft, ...updates } : draft,
        ),
      );
    },
    [commit],
  );

  const addFiles = useCallback(
    (files: Iterable<File>) => {
      for (const file of files) {
        const id = makeAttachmentId();
        const type = getAttachmentType(file);
        const previewUrl = type.startsWith("image/")
          ? URL.createObjectURL(file)
          : undefined;
        commit((prev) => [
          ...prev,
          {
            id,
            name: file.name,
            size: file.size,
            type,
            status: "uploading",
            progress: 0,
            previewUrl,
          },
        ]);

        const controller = new AbortController();
        const { signal } = controller;
        const done = (async () => {
          try {
            const work = direct
              ? prepareDirectAttachment(file)
              : prepareAttachment({
                  file,
                  signal,
                  getUploadUrl: () => generateUploadUrl(),
                  /* The converter is also the stage boundary: it only ever
                     runs once the bytes have landed, so flipping the chip
                     here saves threading a second callback through
                     prepareAttachment. */
                  convertDocument: ({ storageId, name }) => {
                    patch(id, { status: "reading", progress: 1 });
                    return convertDocument({
                      storageId: storageId as Id<"_storage">,
                      name,
                    });
                  },
                  onProgress: (fraction) => patch(id, { progress: fraction }),
                });
            const upload = await untilStopped(work, signal);
            /* Compression can shrink and rename an image — keep the chip
               honest about what will actually send. */
            patch(id, {
              status: "ready",
              progress: 1,
              upload,
              name: upload.name,
              size: upload.size,
              type: upload.type,
            });
          } catch (error) {
            if (signal.aborted) return;
            if (!(error instanceof AttachmentError)) {
              console.error("Attachment failed.", error);
            }
            patch(id, { status: "error", error: attachmentErrorText(error) });
          } finally {
            pendingRef.current.delete(id);
          }
        })();
        pendingRef.current.set(id, { done, controller });
      }
    },
    [commit, patch, direct, generateUploadUrl, convertDocument],
  );

  /* Nothing can send a file that left the tray, so its upload stops too. */
  const drop = useCallback(
    (leaves: (draft: AttachmentDraft) => boolean) => {
      const leaving = draftsRef.current.filter(leaves);
      for (const { id } of leaving) pendingRef.current.get(id)?.controller.abort();
      freePreviews(leaving);
      commit((prev) => prev.filter((draft) => !leaves(draft)));
    },
    [commit],
  );
  const remove = useCallback(
    (id: string) => drop((draft) => draft.id === id),
    [drop],
  );
  const clear = useCallback(() => drop(() => true), [drop]);

  /* Leaving the page empties the tray, unless a send is waiting on it: that
     message still needs its files. */
  useEffect(
    () => () => {
      if (sendingRef.current) freePreviews(draftsRef.current);
      else clear();
    },
    [clear],
  );

  /** Waits for every in-flight upload, then hands over the tray in order. A
   * file that didn't make it holds the send: it stays on screen with its
   * reason, and no message leaves without it. */
  const resolve = useCallback(async (): Promise<AttachmentUpload[]> => {
    sendingRef.current = true;
    while (pendingRef.current.size > 0) {
      await Promise.allSettled(
        [...pendingRef.current.values()].map(({ done }) => done),
      );
    }
    sendingRef.current = false;
    const uploads = draftsRef.current.flatMap(({ upload }) => upload ?? []);
    if (uploads.length < draftsRef.current.length) {
      showToast("That didn't send. A file didn't upload.");
      throw new Error("An attachment didn't upload.");
    }
    return uploads;
  }, []);

  return { drafts, addFiles, remove, clear, resolve };
}
