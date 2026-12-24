import { ConvexError } from "convex/values";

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
