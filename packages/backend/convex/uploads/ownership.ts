import { v } from "convex/values";

import type { Id } from "../_generated/dataModel";
import { internalMutation, type MutationCtx } from "../_generated/server";
import { appError, mutation } from "../membership/guard";

/* Storage provenance for files a client names by id (message attachments,
   document conversion, voice clips). Convex upload URLs carry no owner, so
   ownership is recorded in the uploads table:

   - Server-made files (generated images) are registered to their owner in
     the same step that creates or publishes them (registerServerFiles,
     inference:attachGeneratedImage), so they are never claimable.
   - The composer calls uploads/ownership:register right after each upload.
   - claimUploads, run by send, enqueue, convert and transcribe: a file with
     a row must belong to the caller; a file with no row is claimed by the
     caller only while fresh (UPLOAD_CLAIM_WINDOW_MS), which keeps clients
     that predate register working; an older unclaimed file is refused.

   Residual race (design doc, section 12): within the first hour, someone who
   already holds another person's fresh, random, unregistered storage id
   could claim it first. Client upload ids reach only the uploader's browser
   until register runs, and generated files are registered at creation. */

export const UPLOAD_CLAIM_WINDOW_MS = 60 * 60 * 1000;

const UNAVAILABLE = "That file isn't available. Attach it again.";

async function uploadRow(ctx: MutationCtx, storageId: Id<"_storage">) {
  return await ctx.db
    .query("uploads")
    .withIndex("by_storage", (q) => q.eq("storageId", storageId))
    .first();
}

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
    const row = await uploadRow(ctx, storageId);
    if (row) {
      if (row.userId !== userId) throw appError("ATTACHMENT_UNAVAILABLE", UNAVAILABLE);
      continue;
    }
    const meta = await ctx.db.system.get(storageId);
    if (!meta) throw appError("ATTACHMENT_UNAVAILABLE", UNAVAILABLE);
    if (meta._creationTime < now - UPLOAD_CLAIM_WINDOW_MS) {
      throw appError(
        "ATTACHMENT_EXPIRED",
        "This attachment was uploaded more than an hour ago and can't be sent now. Remove it and attach the file again.",
      );
    }
    await ctx.db.insert("uploads", { storageId, userId, claimedAt: now });
  }
}

/** Records server-made files as owned by `userId`. Call before the id is published anywhere. */
export async function registerServerFiles(
  ctx: MutationCtx,
  userId: string,
  storageIds: ReadonlyArray<Id<"_storage">>,
): Promise<void> {
  const now = Date.now();
  for (const storageId of storageIds) {
    const row = await uploadRow(ctx, storageId);
    if (!row) await ctx.db.insert("uploads", { storageId, userId, claimedAt: now });
  }
}

/**
 * Whether a purge or lock may delete this stored file for `userId`: yes when
 * it is theirs, or when it predates ownership records (no row); no when the
 * row names someone else.
 */
export async function mayDeleteStoredFile(
  ctx: MutationCtx,
  userId: string,
  storageId: Id<"_storage">,
): Promise<boolean> {
  const row = await uploadRow(ctx, storageId);
  if (!row) return true;
  if (row.userId !== userId) return false;
  await ctx.db.delete(row._id);
  return true;
}

/** The composer calls this right after an upload lands, binding the file to the caller. */
export const register = mutation({
  args: { storageId: v.id("_storage") },
  returns: v.null(),
  handler: async (ctx, { storageId }) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw appError("NOT_SIGNED_IN", "Sign in to continue.");
    await claimUploads(ctx, identity.subject, [storageId]);
    return null;
  },
});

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

/** Internal: registerServerFiles for actions that store files (image worker). */
export const registerServerFilesInternal = internalMutation({
  args: { userId: v.string(), storageIds: v.array(v.id("_storage")) },
  returns: v.null(),
  handler: async (ctx, { userId, storageIds }) => {
    await registerServerFiles(ctx, userId, storageIds);
    return null;
  },
});

/**
 * Internal: deletes a stored file only when the signed-in caller is its
 * recorded owner (transcription clips). Returns whether it deleted.
 */
export const deleteOwnedFile = internalMutation({
  args: { storageId: v.id("_storage") },
  returns: v.boolean(),
  handler: async (ctx, { storageId }) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) return false;
    const row = await uploadRow(ctx, storageId);
    if (!row || row.userId !== identity.subject) return false;
    await ctx.db.delete(row._id);
    if (await ctx.db.system.get(storageId)) await ctx.storage.delete(storageId);
    return true;
  },
});
