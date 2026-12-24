/* Upload size limit shared by the upload route (uploads/ownership.ts) and the
   web composer (apps/v2/lib/attachments.ts). No Convex functions here, so the
   client can import it without pulling in server code. */

/** Largest file the upload route stores: 20 MiB. */
export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

const MB = 1024 * 1024;

/** "This file is 23 MB. The limit is 20 MB." Sizes round up, so a file just
 *  over the limit never reads as equal to it. */
export function uploadTooLargeMessage(bytes: number): string {
  const size = Math.ceil((bytes / MB) * 10) / 10;
  const limit = MAX_UPLOAD_BYTES / MB;
  return `This file is ${Number.isInteger(size) ? size : size.toFixed(1)} MB. The limit is ${limit} MB.`;
}
