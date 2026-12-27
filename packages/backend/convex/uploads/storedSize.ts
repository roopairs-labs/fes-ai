import type { Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import type { AttachmentForPrompt } from "../inference/attachments";

type SentFile = { storageId?: Id<"_storage">; size: number; type?: string };

const isImage = (type: string | undefined) => type?.startsWith("image/") ?? false;

/**
 * Whether a file is over `limit` bytes, images excepted. A stored file is
 * judged by the size and type storage has for it: the ones on the message are
 * only what the tab said. A file with no stored copy (older messages carried
 * some inline) has nothing else to go by.
 */
async function isFileOver(ctx: QueryCtx, file: SentFile, limit: number): Promise<boolean> {
  const stored = file.storageId ? await ctx.db.system.get(file.storageId) : null;
  if ((stored?.size ?? file.size) <= limit) return false;
  return !isImage(file.type) || !isImage(stored?.contentType ?? file.type);
}

/** Whether any of these files is over `limit` bytes, images excepted. */
export async function hasFileOver(
  ctx: QueryCtx,
  files: readonly SentFile[] | undefined,
  limit: number,
): Promise<boolean> {
  const over = await Promise.all((files ?? []).map((file) => isFileOver(ctx, file, limit)));
  return over.includes(true);
}

/** In the composer's own words for the cap (attachmentRejectionReason). */
const LEFT_OUT = "Free plan attachments are limited to 1 MB, so its contents are left out.";

/** The files as a free plan's model reads them: one over `limit` bytes is only
 *  its name and why its contents aren't there. */
export async function leaveOutFilesOver(
  ctx: QueryCtx,
  files: AttachmentForPrompt[] | undefined,
  limit: number,
): Promise<AttachmentForPrompt[] | undefined> {
  if (!files) return files;
  return await Promise.all(
    files.map(async (file) => {
      if (!(await isFileOver(ctx, file, limit))) return file;
      const { name, size, type } = file;
      return { name, size, type, skippedReason: LEFT_OUT };
    }),
  );
}
