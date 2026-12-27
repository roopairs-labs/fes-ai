import { ConvexError } from "convex/values";

import { teamErrorText } from "@/lib/team-access";

/* Upload refusals from the backend (convex/uploads/ownership.ts) carry a
   stable code and a message written for the person sending. Send and queue
   show that message instead of the generic retry toast, because retrying
   can't help: the file has to be attached again. */
const UPLOAD_CODES = new Set(["UPLOAD_NOT_AVAILABLE", "UPLOAD_EXPIRED"]);

/** The server's message for an upload refusal, or null for any other error. */
export function uploadErrorMessage(error: unknown): string | null {
  if (!(error instanceof ConvexError)) return null;
  const data: unknown = error.data;
  if (typeof data !== "object" || data === null) return null;
  const { code, message } = data as { code?: unknown; message?: unknown };
  if (typeof code !== "string" || !UPLOAD_CODES.has(code)) return null;
  return typeof message === "string" && message.trim() ? message : null;
}

/** Why a file can't be attached, already in words for the person attaching it. */
export class AttachmentError extends Error {}

export const UPLOAD_FAILED_MESSAGE = "Couldn't upload this file. Remove it and attach it again.";
export const UPLOAD_OFFLINE_MESSAGE =
  "Couldn't upload this file. Check your connection, then remove it and attach it again.";
export const UNREADABLE_IMAGE_MESSAGE =
  "Couldn't open this image. Save it as a JPEG or PNG and attach that instead.";

/** What a failed file says in the tray: our reason, the server's, or what to
 *  do next. Never the raw error. */
export function attachmentErrorText(error: unknown): string {
  return error instanceof AttachmentError
    ? error.message
    : teamErrorText(error, UPLOAD_FAILED_MESSAGE);
}
