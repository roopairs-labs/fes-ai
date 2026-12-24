/* Upload and inline image size limits shared by the server (the upload route
   in uploads/ownership.ts, lockedInference.ts) and the web composer
   (apps/v2/lib/attachments.ts, lib/locked/use-locked-thread.ts). No Convex functions here, so the
   client can import it without pulling in server code. */

const MB = 1024 * 1024;

/** Largest file the upload route stores: 20 MiB. */
export const MAX_UPLOAD_BYTES = 20 * MB;

/** Largest image a locked chat sends inline, after compression: 10 MiB.
 *  Locked chats never upload; the image rides as a data URL in the turn's
 *  request (lockedInference.ts), and Convex caps an HTTP action's request
 *  at 20 MiB, about 15 MiB of it base64. */
export const MAX_INLINE_IMAGE_BYTES = 10 * MB;
/** All of one locked turn's images together: 12 MiB (16 MiB as base64),
 *  leaving room for the opened transcript in the same request. */
export const MAX_INLINE_IMAGES_TOTAL_BYTES = 12 * MB;
/** A whole locked turn request, transcript and images, as read off the
 *  wire: 20 MiB, Convex's own cap on an HTTP action request. Checked on
 *  Content-Length and again while reading, before anything is parsed. */
export const MAX_LOCKED_REQUEST_BYTES = 20 * MB;
export const LOCKED_REQUEST_TOO_LARGE_MESSAGE =
  "This chat and its images are too large to send in one turn. Remove an image or start a new chat.";

/** The image types a locked turn sends: what models read and what the tab
 *  produces (compressImage writes JPEG or WebP; PNG and GIF pass as is). */
export const LOCKED_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;
export const LOCKED_IMAGE_TYPE_MESSAGE =
  "Locked chats can send PNG, JPEG, WebP or GIF images. Remove this one to send.";
const INLINE_IMAGE_PREFIX = /^data:image\/(?:png|jpeg|webp|gif);base64,/;

function isBase64Char(code: number): boolean {
  return (
    (code >= 65 && code <= 90) || // A-Z
    (code >= 97 && code <= 122) || // a-z
    (code >= 48 && code <= 57) || // 0-9
    code === 43 || // +
    code === 47 // /
  );
}

/** True for `data:image/(png|jpeg|webp|gif);base64,` plus well-formed
 *  base64 (whole quads, padding only at the end) and nothing else. A plain
 *  loop, not a regex: the body can be 16 MB. */
export function isInlineImageDataUrl(url: string): boolean {
  const prefix = INLINE_IMAGE_PREFIX.exec(url.slice(0, 32));
  if (!prefix) return false;
  const start = prefix[0].length;
  const length = url.length - start;
  if (length === 0 || length % 4 !== 0) return false;
  const padding = url.endsWith("==") ? 2 : url.endsWith("=") ? 1 : 0;
  for (let i = start; i < url.length - padding; i += 1) {
    if (!isBase64Char(url.charCodeAt(i))) return false;
  }
  return true;
}

/** "This file is 23 MB. The limit is 20 MB." Sizes round up, so a file just
 *  over the limit never reads as equal to it. */
export function uploadTooLargeMessage(bytes: number): string {
  return `This file is ${megabytes(bytes)} MB. The limit is ${MAX_UPLOAD_BYTES / MB} MB.`;
}

/** A locked chat sends only images: its turn has no server stage to read a
 *  file on, and its rows store no attachments, so anything else would be
 *  dropped without the model ever seeing it. */
export const LOCKED_IMAGES_ONLY_MESSAGE = "Locked chats can only include images. Remove the file to send.";

/** The fields a locked turn's message may carry (lockedInference.ts
 *  WireMessage). Tabs have sent exactly these since locked chats began. */
const LOCKED_WIRE_FIELDS = new Set(["role", "content", "images"]);

/**
 * LOCKED_IMAGES_ONLY_MESSAGE when any message of a locked turn carries
 * something besides its text and images (a file's text, a document), which
 * the turn would otherwise drop without a word; null when none does.
 */
export function lockedTurnFileRejection(messages: readonly unknown[]): string | null {
  for (const message of messages) {
    if (message === null || typeof message !== "object") continue;
    if (Object.keys(message).some((field) => !LOCKED_WIRE_FIELDS.has(field))) return LOCKED_IMAGES_ONLY_MESSAGE;
  }
  return null;
}

function megabytes(bytes: number): string {
  const size = Math.ceil((bytes / MB) * 10) / 10;
  return Number.isInteger(size) ? String(size) : size.toFixed(1);
}

/** Decoded size of a base64 data URL (or bare base64), without decoding it. */
export function dataUrlBytes(url: string): number {
  const comma = url.indexOf(",");
  const base64 = comma >= 0 ? url.slice(comma + 1) : url;
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((base64.length * 3) / 4) - padding);
}

/** "This image is 14 MB. A locked chat sends images up to 10 MB each." */
export function inlineImageTooLargeMessage(bytes: number): string {
  return `This image is ${megabytes(bytes)} MB. A locked chat sends images up to ${MAX_INLINE_IMAGE_BYTES / MB} MB each.`;
}

/**
 * Why a locked turn's inline images can't go, or null when they can: one
 * over MAX_INLINE_IMAGE_BYTES, all of them together over
 * MAX_INLINE_IMAGES_TOTAL_BYTES, or anything but a well-formed base64 data
 * URL of a LOCKED_IMAGE_TYPES image (isInlineImageDataUrl).
 * The tab checks before sending and the server again on the request.
 */
export function inlineImagesRejection(images: readonly unknown[]): string | null {
  let total = 0;
  for (const image of images) {
    if (typeof image !== "string" || !isInlineImageDataUrl(image)) {
      return "An image in this message can't be read. Attach it again.";
    }
    const bytes = dataUrlBytes(image);
    if (bytes > MAX_INLINE_IMAGE_BYTES) return inlineImageTooLargeMessage(bytes);
    total += bytes;
  }
  if (total > MAX_INLINE_IMAGES_TOTAL_BYTES) {
    return `These images add up to ${megabytes(total)} MB. A locked chat sends up to ${MAX_INLINE_IMAGES_TOTAL_BYTES / MB} MB of images at once.`;
  }
  return null;
}
