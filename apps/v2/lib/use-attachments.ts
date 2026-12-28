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
  /** Object URL for image previews — revoked as the draft leaves the tray. */
  previewUrl?: string;
  error?: string;
  upload?: AttachmentUpload;
};

/** A tray file's way to storage: what it becomes, how to stop it, and, while a
 *  send is waiting on it, how to call that send off. */
type Upload = {
  result: Promise<AttachmentUpload>;
  controller: AbortController;
  holdSend?: (reason: unknown) => void;
};

/** Why a send was called off when its files changed under it. */
const TAKEN_OUT = new Error("An attachment was taken out.");
const DISCARDED = new Error("The message was thrown away.");

export function useAttachments({
  /* Locked chats have nowhere to upload to: their files go from this tab
     straight into the turn, so there's no storage round trip and no
     progress to report. See prepareDirectAttachment. */
  direct = false,
  /* What the files are for, when that can change while the composer stays:
     the question form's files go once another question takes over. With no
     question on screen they stay, so a look at another page loses none. */
  owner,
}: { direct?: boolean; owner?: string } = {}) {
  const generateUploadUrl = useMutation(
    api.messages.generateAttachmentUploadUrl,
  );
  const convertDocument = useAction(api.attachmentMarkdown.convert);
  const [drafts, setDrafts] = useState<AttachmentDraft[]>([]);
  /* The tray as of now, written ahead of its render, plus the upload behind
     each draft. */
  const draftsRef = useRef<AttachmentDraft[]>([]);
  const uploadsRef = useRef(new Map<string, Upload>());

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
        const result = direct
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
        uploadsRef.current.set(id, { result, controller });
        result.then(
          /* Compression can shrink and rename an image — keep the chip
             honest about what will actually send. */
          (upload) =>
            patch(id, {
              status: "ready",
              progress: 1,
              upload,
              name: upload.name,
              size: upload.size,
              type: upload.type,
            }),
          (error: unknown) => {
            if (signal.aborted) return;
            if (!(error instanceof AttachmentError)) {
              console.error("Attachment failed.", error);
            }
            patch(id, { status: "error", error: attachmentErrorText(error) });
          },
        );
      }
    },
    [commit, patch, direct, generateUploadUrl, convertDocument],
  );

  /* Nothing can send a file that left the tray, so its upload stops too, and
     a send that was waiting on it doesn't go. */
  const drop = useCallback(
    (leaves: (draft: AttachmentDraft) => boolean) => {
      for (const { id, previewUrl } of draftsRef.current.filter(leaves)) {
        const upload = uploadsRef.current.get(id);
        upload?.holdSend?.(TAKEN_OUT);
        upload?.controller.abort();
        uploadsRef.current.delete(id);
        if (previewUrl) URL.revokeObjectURL(previewUrl);
      }
      commit((prev) => prev.filter((draft) => !leaves(draft)));
    },
    [commit],
  );

  const remove = useCallback(
    (id: string) => drop((draft) => draft.id === id),
    [drop],
  );

  /** Empties the tray, or takes out only the files that were just sent:
   * anything attached since then is for the next message. */
  const clear = useCallback(
    (sent?: readonly AttachmentUpload[]) =>
      drop(({ upload }) => !sent || (!!upload && sent.includes(upload))),
    [drop],
  );

  /** Empties the tray for a message that was thrown away: a send waiting on
   *  these files stops without saying anything. */
  const discard = useCallback(() => {
    for (const upload of uploadsRef.current.values()) {
      upload.holdSend?.(DISCARDED);
      upload.holdSend = undefined;
    }
    drop(() => true);
  }, [drop]);

  /* The composer, or what the files were for, is going away. Uploads a send
     is waiting on belong to that message now and carry on. */
  const leave = useCallback(() => {
    for (const [id, { holdSend }] of uploadsRef.current) {
      if (holdSend) uploadsRef.current.delete(id);
    }
    drop(() => true);
  }, [drop]);
  const [filesFor, setFilesFor] = useState(owner);
  if (owner && owner !== filesFor) setFilesFor(owner);
  useEffect(() => leave, [leave, filesFor]);

  /** The files in the tray right now, in order, once every one has landed. A
   * message goes with exactly these or not at all: one that fails, or is
   * taken out, calls the send off right away and says so. */
  const resolve = useCallback(async (): Promise<AttachmentUpload[]> => {
    const uploads = [...uploadsRef.current.values()];
    try {
      return await new Promise<AttachmentUpload[]>((send, holdSend) => {
        for (const upload of uploads) upload.holdSend = holdSend;
        Promise.all(uploads.map(({ result }) => result)).then(send, holdSend);
      });
    } catch (reason) {
      if (reason !== DISCARDED) {
        showToast(
          reason === TAKEN_OUT
            ? "That didn't send. A file was taken out."
            : "That didn't send. A file didn't upload.",
        );
      }
      /* The files that stayed in the tray are still for the next try. Once
         the composer is gone, there is none. */
      const inTray = new Set(uploadsRef.current.values());
      for (const upload of uploads) {
        if (!inTray.has(upload)) upload.controller.abort();
      }
      throw reason;
    } finally {
      for (const upload of uploads) upload.holdSend = undefined;
    }
  }, []);

  return { drafts, addFiles, remove, clear, discard, resolve };
}
