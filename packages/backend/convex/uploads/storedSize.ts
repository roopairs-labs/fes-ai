import type { Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";

type SentFile = { storageId?: Id<"_storage">; size: number; type?: string };

const isImage = (type: string | undefined) => type?.startsWith("image/") ?? false;

/**
 * Whether any of a message's files is over `limit` bytes, images excepted.
 * A stored file is judged by the size and type storage has for it: the ones
 * on the message are only what the tab said. A file with no stored copy
 * (older messages carried some inline) has nothing else to go by.
 */
export async function hasFileOver(
  ctx: QueryCtx,
  files: readonly SentFile[] | undefined,
  limit: number,
): Promise<boolean> {
  for (const file of files ?? []) {
    const stored = file.storageId ? await ctx.db.system.get(file.storageId) : null;
    if ((stored?.size ?? file.size) <= limit) continue;
    if (!isImage(file.type) || !isImage(stored?.contentType ?? file.type)) return true;
  }
  return false;
}
