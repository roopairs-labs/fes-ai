import { v } from "convex/values";

import type { Id } from "../_generated/dataModel";
import { internalMutation, type MutationCtx } from "../_generated/server";
import { appError } from "../membership/guard";

/* Storage provenance for files a client names by id (message attachments,
   document conversion, voice clips). Before this, any signed-in caller who
   learned a storage id (storage URLs embed it, and share pages hand some
   out) could attach, convert or, through transcription, delete someone
   else's file.

   Rule, applied by claimUploads:
   - a file with an uploads row must belong to the caller;
   - a file with no row is claimed by the caller, but only while it is fresh
     (created within UPLOAD_CLAIM_WINDOW_MS). That is the grace path: the
     current client and old clients keep working unchanged, because the
     upload, the conversion and the send all happen as one composer session.
     A draft older than the window has to attach its file again;
   - an older unclaimed file is refused, so ids learned from old links can't
     be claimed. */

export const UPLOAD_CLAIM_WINDOW_MS = 24 * 60 * 60 * 1000;

export async function claimUploads(
  ctx: MutationCtx,
  userId: string,
  storageIds: ReadonlyArray<Id<"_storage"> | undefined>,
): Promise<void> {
  const now = Date.now();
  const seen = new Set<string>();
  for (const storageId of storageIds) {
    if (!storageId || seen.has(storageId)) continue;
    seen.add(storageId);
    const row = await ctx.db
      .query("uploads")
      .withIndex("by_storage", (q) => q.eq("storageId", storageId))
      .first();
    if (row) {
      if (row.userId !== userId) {
        throw appError("ATTACHMENT_UNAVAILABLE", "That file isn't available. Attach it again.");
      }
      continue;
    }
    const meta = await ctx.db.system.get(storageId);
    if (!meta) {
      throw appError("ATTACHMENT_UNAVAILABLE", "That file isn't available. Attach it again.");
    }
    if (meta._creationTime < now - UPLOAD_CLAIM_WINDOW_MS) {
      throw appError("ATTACHMENT_EXPIRED", "That file was uploaded too long ago. Attach it again.");
    }
    await ctx.db.insert("uploads", { storageId, userId, claimedAt: now });
  }
}

/** Internal: claimUploads for the signed-in caller, for actions. */
export const claimForCaller = internalMutation({
  args: { storageIds: v.array(v.id("_storage")) },
  returns: v.null(),
  handler: async (ctx, { storageIds }) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw appError("NOT_SIGNED_IN", "Sign in to continue.");
    await claimUploads(ctx, identity.subject, storageIds);
    return null;
  },
});
