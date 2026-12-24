/* Upload and inline image size limits shared by the server (the upload route
   in uploads/ownership.ts, lockedInference.ts) and the web composer
   (apps/v2/lib/attachments.ts, lib/locked/use-locked-thread.ts). No Convex functions here, so the
   client can import it without pulling in server code. */

const MB = 1024 * 1024;

/** Largest file the upload route stores: 20 MiB. */
export const MAX_UPLOAD_BYTES = 20 * MB;

/** All of one locked turn's images together, after compression: 8 MiB,
 *  about 10.7 MiB as base64. Locked chats never upload; the images ride as
 *  data URLs in the turn's request (lockedInference.ts), which has to fit
 *  in an action's 64 MiB of memory (MAX_LOCKED_REQUEST_BYTES). */
export const MAX_INLINE_IMAGES_TOTAL_BYTES = 8 * MB;
/** Largest single inline image: the same 8 MiB, since one image can't be
 *  more than the turn's total. */
export const MAX_INLINE_IMAGE_BYTES = MAX_INLINE_IMAGES_TOTAL_BYTES;
/** A whole locked turn request, transcript and images, as read off the
 *  wire: 12 MiB. Checked on Content-Length and again while reading, before
 *  anything is parsed. Images at their cap leave about 1.3 MiB for the
 *  opened transcript. Peak memory while reading, roughly: the 12 MiB byte
 *  buffer, plus the decoded string (12 MiB as Latin-1, twice that if it
 *  isn't ASCII, though base64 is), plus the parsed strings (about 12 MiB
 *  more), so about 36 MiB, under the action's 64 MiB. */
export const MAX_LOCKED_REQUEST_BYTES = 12 * MB;
export const LOCKED_REQUEST_TOO_LARGE_MESSAGE =
  "This chat and its images are too large to send in one turn. Remove an image or start a new chat.";

/** Containers (`{` or `[`) and nesting a locked turn request may have before
 *  it is parsed. A real request is an object holding one array of
 *  messages, each an object with maybe an images array: two or three
 *  containers a message and depth 4. 20,000 covers a chat of several
 *  thousand messages; a body of tiny objects (`[{},{},...]`) would make
 *  JSON.parse allocate far past the action's memory and is refused first. */
export const MAX_LOCKED_REQUEST_CONTAINERS = 20_000;
export const MAX_LOCKED_REQUEST_DEPTH = 32;
/** Values a request may hold, counted as containers plus commas and colons
 *  outside strings (each separates or labels one value). A real request
 *  has about 10 a message; a wide array of numbers (`[1,1,1,...]`) or an
 *  object with millions of keys would make JSON.parse allocate far past
 *  the action's memory. */
export const MAX_LOCKED_REQUEST_VALUES = 100_000;

/**
 * One cheap pass over a JSON text (bytes or a string), tracking only
 * whether it is inside a string and escapes: "containers" when it opens
 * more than MAX_LOCKED_REQUEST_CONTAINERS objects and arrays outside
 * strings, "depth" when they nest deeper than MAX_LOCKED_REQUEST_DEPTH,
 * "values" when containers, commas and colons outside strings together
 * pass MAX_LOCKED_REQUEST_VALUES (wide arrays and objects), else null. Byte-safe for UTF-8: multi-byte sequences never contain the
 * ASCII quote, backslash or brackets.
 */
export function jsonShapeProblem(
  text: Uint8Array | string,
  length = text.length,
): "containers" | "depth" | "values" | null {
  const isString = typeof text === "string";
  let inString = false;
  let escaped = false;
  let containers = 0;
  let separators = 0;
  let depth = 0;
  for (let i = 0; i < length; i += 1) {
    const code = isString ? text.charCodeAt(i) : text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (code === 92) escaped = true; // backslash
      else if (code === 34) inString = false; // quote
      continue;
    }
    if (code === 34) inString = true;
    else if (code === 123 || code === 91) {
      // { or [
      containers += 1;
      depth += 1;
      if (containers > MAX_LOCKED_REQUEST_CONTAINERS) return "containers";
      if (depth > MAX_LOCKED_REQUEST_DEPTH) return "depth";
      if (containers + separators > MAX_LOCKED_REQUEST_VALUES) return "values";
    } else if (code === 125 || code === 93) depth -= 1; // } or ]
    else if (code === 44 || code === 58) {
      // , or :
      separators += 1;
      if (containers + separators > MAX_LOCKED_REQUEST_VALUES) return "values";
    }
  }
  return null;
}

/** Why the tab shouldn't send this serialized locked turn request (the
 *  exact JSON it will post), or null: over MAX_LOCKED_REQUEST_BYTES in
 *  UTF-8, or a shape the server refuses (jsonShapeProblem). Same plain
 *  message as the server's 413, so a user never meets the 413 itself. */
export function lockedRequestRejection(body: string): string | null {
  if (new TextEncoder().encode(body).length > MAX_LOCKED_REQUEST_BYTES) return LOCKED_REQUEST_TOO_LARGE_MESSAGE;
  return jsonShapeProblem(body) ? LOCKED_REQUEST_TOO_LARGE_MESSAGE : null;
}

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

/** The cap, as the user reads it. */
export const INLINE_IMAGES_LIMIT_MESSAGE = `Images in one locked message can total up to ${MAX_INLINE_IMAGES_TOTAL_BYTES / MB} MB.`;

/** "This image is 9.2 MB. Images in one locked message can total up to 8 MB." */
export function inlineImageTooLargeMessage(bytes: number): string {
  return `This image is ${megabytes(bytes)} MB. ${INLINE_IMAGES_LIMIT_MESSAGE}`;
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
    return `These images add up to ${megabytes(total)} MB. ${INLINE_IMAGES_LIMIT_MESSAGE}`;
  }
  return null;
}
