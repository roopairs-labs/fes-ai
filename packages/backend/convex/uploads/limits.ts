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

/** "This file is 23 MB. The limit is 20 MB." Sizes round up, so a file just
 *  over the limit never reads as equal to it. */
export function uploadTooLargeMessage(bytes: number): string {
  return `This file is ${megabytes(bytes)} MB. The limit is ${MAX_UPLOAD_BYTES / MB} MB.`;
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
 * MAX_INLINE_IMAGES_TOTAL_BYTES, or something that isn't a data URL string.
 * The tab checks before sending and the server again on the request.
 */
export function inlineImagesRejection(images: readonly unknown[]): string | null {
  let total = 0;
  for (const image of images) {
    if (typeof image !== "string") return "An image in this message can't be read. Attach it again.";
    const bytes = dataUrlBytes(image);
    if (bytes > MAX_INLINE_IMAGE_BYTES) return inlineImageTooLargeMessage(bytes);
    total += bytes;
  }
  if (total > MAX_INLINE_IMAGES_TOTAL_BYTES) {
    return `These images add up to ${megabytes(total)} MB. A locked chat sends up to ${MAX_INLINE_IMAGES_TOTAL_BYTES / MB} MB of images at once.`;
  }
  return null;
}
