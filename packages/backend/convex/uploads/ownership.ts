import { v } from "convex/values";

import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { httpAction, internalMutation, type MutationCtx } from "../_generated/server";
import { appError, isStillAllowed } from "../membership/guard";

/* Storage provenance for every file a client names by id: message and queued
   attachments, document conversion, voice clips, integration and skill logos
   and banners.

   - Upload: generateAttachmentUploadUrl and integrations:generateUploadUrl
     (legacy names, no args) return a one-use URL to this deployment's
     POST /uploads/file route instead of a raw storage upload URL. The route
     spends the ticket, stores the bytes and records the ticket's owner in the
     uploads table, all server side. Clients, old tabs included, keep doing
     what they did: POST the file, read back { storageId }, send.
   - Server-made files (generated images) are recorded to their owner in the
     step that creates or publishes them (registerServerFiles).
   - claimUploads, run wherever a client names a storage id: the file must
     have an uploads row naming the caller. A row never attached must be used
     within UPLOAD_CLAIM_WINDOW_MS; after that it is an orphan (sweep below).
     A file with no row (stored before this shipped) is refused; flows that
     reuse a file already in the caller's chat (edit, retry, branch) don't
     claim, so they keep working.
   - Deletes (purge, lock, replaced logos, removed listings) never delete a
     file recorded as someone else's.
   - sweepOrphans (cron) deletes files never attached within the window, and
     spent or expired tickets. Bounded per run. */

/** How long an upload ticket stays valid, matching Convex's own upload URLs.
 *  Short on purpose: a ticket is a bearer credential for writing a file, and
 *  the composer asks for one right before each upload. */
export const UPLOAD_TICKET_TTL_MS = 60 * 60 * 1000;
/** How long a recorded, never attached upload can still be attached. Longer
 *  than the ticket on purpose: the file is already stored and owned, and a
 *  composer draft can sit in an open tab for hours before send (main never
 *  expired drafts). A day keeps those drafts sendable while letting the
 *  sweep reclaim files nobody sent. */
export const UPLOAD_CLAIM_WINDOW_MS = 24 * 60 * 60 * 1000;
/** Tickets one person may be issued per ticket lifetime (volume limit on
 *  upload URLs). Expired tickets don't count. Each composer file, voice clip
 *  or logo uses one, so 200 an hour is well above heavy normal use. Must stay
 *  below the sweep's hourly capacity (SWEEP_BATCH * runs per hour), so one
 *  person's never-sent uploads can't outpace cleanup. */
export const MAX_OPEN_UPLOAD_TICKETS = 200;
/** Largest body the upload route stores (20 MiB), shared with the composer. */
export { MAX_UPLOAD_BYTES } from "./limits";
import { MAX_UPLOAD_BYTES } from "./limits";
export const UPLOAD_PATH = "/uploads/file";
/** Orphan files (and old tickets) deleted per sweep run, and how often it runs (crons.ts). */
export const SWEEP_BATCH = 200;
export const SWEEP_INTERVAL_MINUTES = 15;

/** The friendly text behind UPLOAD_NOT_AVAILABLE, also used when a queued turn fails. */
export const UPLOAD_UNAVAILABLE_MESSAGE = "That file isn't available. Attach it again.";
const UNAVAILABLE = UPLOAD_UNAVAILABLE_MESSAGE;

function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return base64url(new Uint8Array(digest));
}

async function uploadRow(ctx: MutationCtx, storageId: Id<"_storage">) {
  return await ctx.db
    .query("uploads")
    .withIndex("by_storage", (q) => q.eq("storageId", storageId))
    .first();
}

/**
 * Issues a one-use upload URL bound to `userId`. Same return shape as
 * ctx.storage.generateUploadUrl(), so old clients POST to it unchanged.
 */
export async function issueUploadUrl(ctx: MutationCtx, userId: string): Promise<string> {
  const now = Date.now();
  const open = await ctx.db
    .query("uploadTickets")
    .withIndex("by_user_expires", (q) => q.eq("userId", userId).gt("expiresAt", now))
    .take(MAX_OPEN_UPLOAD_TICKETS);
  if (open.length >= MAX_OPEN_UPLOAD_TICKETS) {
    throw appError("UPLOAD_LIMIT", "Too many uploads in the last hour. Try again later.");
  }
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  const token = base64url(bytes);
  await ctx.db.insert("uploadTickets", {
    userId,
    tokenHash: await hashToken(token),
    expiresAt: now + UPLOAD_TICKET_TTL_MS,
  });
  const site = (process.env.CONVEX_SITE_URL ?? "http://127.0.0.1:3211").replace(/\/+$/, "");
  return `${site}${UPLOAD_PATH}?ticket=${encodeURIComponent(token)}`;
}

/**
 * Every storage id a client names must be the caller's recorded upload.
 * `attach: true` when the file is being kept (message, queued turn, logo),
 * which marks the row so the orphan sweep leaves it alone.
 */
export async function claimUploads(
  ctx: MutationCtx,
  userId: string,
  storageIds: ReadonlyArray<Id<"_storage"> | undefined>,
  { attach = true }: { attach?: boolean } = {},
): Promise<void> {
  const now = Date.now();
  const seen = new Set<string>();
  for (const storageId of storageIds) {
    if (!storageId || seen.has(storageId)) continue;
    seen.add(storageId);
    const row = await uploadRow(ctx, storageId);
    if (!row || row.userId !== userId) throw appError("UPLOAD_NOT_AVAILABLE", UNAVAILABLE);
    if (!(await ctx.db.system.get(storageId))) throw appError("UPLOAD_NOT_AVAILABLE", UNAVAILABLE);
    if (row.attachedAt === undefined) {
      if (row.claimedAt < now - UPLOAD_CLAIM_WINDOW_MS) {
        throw appError(
          "UPLOAD_EXPIRED",
          "This attachment was uploaded too long ago and can't be sent now. Remove it and attach the file again.",
        );
      }
      if (attach) await ctx.db.patch(row._id, { attachedAt: now });
    }
  }
}

/**
 * Records server-made files as owned by `userId`. Call before the id is
 * published anywhere. `attached: true` only in the same write that puts the
 * file on a message; otherwise the file stays sweepable until markAttached.
 */
export async function registerServerFiles(
  ctx: MutationCtx,
  userId: string,
  storageIds: ReadonlyArray<Id<"_storage">>,
  { attached }: { attached: boolean },
): Promise<void> {
  const now = Date.now();
  for (const storageId of storageIds) {
    const row = await uploadRow(ctx, storageId);
    if (!row) {
      await ctx.db.insert("uploads", { storageId, userId, claimedAt: now, ...(attached ? { attachedAt: now } : {}) });
    }
  }
}

/**
 * Marks `userId`'s recorded files as attached. Call in the same write that
 * makes something keep them (a queued turn actually sent, a generated image
 * landing on its message). Rows naming someone else, and files with no row,
 * are left alone.
 */
export async function markAttached(
  ctx: MutationCtx,
  userId: string,
  storageIds: ReadonlyArray<Id<"_storage"> | undefined>,
): Promise<void> {
  const now = Date.now();
  for (const storageId of new Set(storageIds)) {
    if (!storageId) continue;
    const row = await uploadRow(ctx, storageId);
    if (row && row.userId === userId && row.attachedAt === undefined) {
      await ctx.db.patch(row._id, { attachedAt: now });
    }
  }
}

/**
 * Whether a purge, lock, replacement or removal may delete this stored file
 * for `userId`: yes when it is theirs, or when it predates ownership records
 * (no row); no when the row names someone else. Drops the row on yes.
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

/** Deletes `storageId` when `userId` may (mayDeleteStoredFile) and it still exists. */
export async function deleteStoredFileIfOwned(
  ctx: MutationCtx,
  userId: string,
  storageId: Id<"_storage">,
): Promise<void> {
  if (!(await mayDeleteStoredFile(ctx, userId, storageId))) return;
  if (await ctx.db.system.get(storageId)) await ctx.storage.delete(storageId);
}

/**
 * Reserves never-attached files for a queued turn so the sweep can't take
 * them while it waits (an enqueue near the end of the claim window). Call in
 * the enqueue write, after claimUploads. Attached and pre-ship (no row)
 * files need no hold.
 */
export async function holdForQueue(
  ctx: MutationCtx,
  userId: string,
  storageIds: ReadonlyArray<Id<"_storage"> | undefined>,
): Promise<void> {
  for (const storageId of new Set(storageIds)) {
    if (!storageId) continue;
    const row = await uploadRow(ctx, storageId);
    if (row && row.userId === userId && row.attachedAt === undefined) {
      await ctx.db.patch(row._id, { queuedHolds: (row.queuedHolds ?? 0) + 1 });
    }
  }
}

/** Releases one queued turn's holds (sent, cancelled, dropped or its chat deleted). */
export async function releaseQueueHold(
  ctx: MutationCtx,
  userId: string,
  storageIds: ReadonlyArray<Id<"_storage"> | undefined>,
): Promise<void> {
  for (const storageId of new Set(storageIds)) {
    if (!storageId) continue;
    const row = await uploadRow(ctx, storageId);
    if (!row || row.userId !== userId || !row.queuedHolds) continue;
    const left = row.queuedHolds - 1;
    await ctx.db.patch(row._id, { queuedHolds: left > 0 ? left : undefined });
  }
}

/** The ids whose stored bytes are gone (deleted or swept). */
export async function missingStoredFiles(
  ctx: MutationCtx,
  storageIds: ReadonlyArray<Id<"_storage"> | undefined>,
): Promise<Set<Id<"_storage">>> {
  const missing = new Set<Id<"_storage">>();
  for (const storageId of new Set(storageIds)) {
    if (storageId && !(await ctx.db.system.get(storageId))) missing.add(storageId);
  }
  return missing;
}

/** Internal: read check for actions (document conversion, voice clips). Doesn't mark attached. */
export const claimForCaller = internalMutation({
  args: { storageIds: v.array(v.id("_storage")) },
  returns: v.null(),
  handler: async (ctx, { storageIds }) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw appError("NOT_SIGNED_IN", "Sign in to continue.");
    await claimUploads(ctx, identity.subject, storageIds, { attach: false });
    return null;
  },
});

/** Internal: registerServerFiles for actions that store files (image worker).
 *  Not attached: the image is attached when it lands (inference:finalizeLastPendingImage). */
export const registerServerFilesInternal = internalMutation({
  args: { userId: v.string(), storageIds: v.array(v.id("_storage")) },
  returns: v.null(),
  handler: async (ctx, { userId, storageIds }) => {
    await registerServerFiles(ctx, userId, storageIds, { attached: false });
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

/** Internal: spends one upload ticket. Returns its owner, or null when unknown, spent or expired. */
export const spendTicket = internalMutation({
  args: { token: v.string() },
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, { token }) => {
    const tokenHash = await hashToken(token);
    const row = await ctx.db
      .query("uploadTickets")
      .withIndex("by_token", (q) => q.eq("tokenHash", tokenHash))
      .first();
    const now = Date.now();
    if (!row || row.usedAt !== undefined || row.expiresAt <= now) return null;
    await ctx.db.patch(row._id, { usedAt: now });
    // The owner must still have access at redemption, not just at issue:
    // a member removed after asking for the URL gets nothing stored. The
    // ticket is spent either way.
    if (!(await isStillAllowed(ctx, row.userId))) return null;
    return row.userId;
  },
});

/** Internal: records the upload route's stored file to the ticket's owner. */
export const recordUpload = internalMutation({
  args: { storageId: v.id("_storage"), userId: v.string() },
  returns: v.null(),
  handler: async (ctx, { storageId, userId }) => {
    // Access could end while the body streamed in; the route then deletes the file.
    if (!(await isStillAllowed(ctx, userId))) throw appError("NOT_A_MEMBER", "Your account does not have access yet.");
    if (!(await uploadRow(ctx, storageId))) {
      await ctx.db.insert("uploads", { storageId, userId, claimedAt: Date.now() });
    }
    return null;
  },
});

/**
 * Cron: deletes uploads never attached within the claim window and not held
 * by a queued turn (file and
 * row), and tickets that expired over an hour ago. At most SWEEP_BATCH of
 * each per run.
 */
export const sweepOrphans = internalMutation({
  args: {},
  returns: v.object({ files: v.number(), tickets: v.number() }),
  handler: async (ctx) => {
    const now = Date.now();
    const orphans = await ctx.db
      .query("uploads")
      .withIndex("by_sweepable", (q) =>
        q
          .eq("attachedAt", undefined)
          .eq("queuedHolds", undefined)
          .lt("claimedAt", now - UPLOAD_CLAIM_WINDOW_MS),
      )
      .take(SWEEP_BATCH);
    for (const row of orphans) {
      if (await ctx.db.system.get(row.storageId)) await ctx.storage.delete(row.storageId);
      await ctx.db.delete(row._id);
    }
    const tickets = await ctx.db
      .query("uploadTickets")
      .withIndex("by_expires", (q) => q.lt("expiresAt", now - UPLOAD_TICKET_TTL_MS))
      .take(SWEEP_BATCH);
    for (const ticket of tickets) await ctx.db.delete(ticket._id);
    return { files: orphans.length, tickets: tickets.length };
  },
});

/* The ticket is the credential (like a storage upload URL), and the browser
   sends no cookies, so any origin may POST. */
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Max-Age": "600",
};

function reply(status: number, body: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

/** What the upload route needs from Convex, so its failure paths can be tested directly. */
export type UploadDeps = {
  spend(token: string): Promise<string | null>;
  store(file: Blob): Promise<Id<"_storage">>;
  record(storageId: Id<"_storage">, userId: string): Promise<void>;
  discard(storageId: Id<"_storage">): Promise<void>;
};

/**
 * Reads a request body, refusing more than `limit` bytes while reading so an
 * oversized or unlabelled (chunked) body never sits whole in memory. Returns
 * null at limit + 1.
 */
export async function readBounded(request: Request, limit: number): Promise<Blob | null> {
  const type = request.headers.get("content-type") ?? "";
  if (!request.body) return new Blob([], { type });
  const reader = request.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value as Uint8Array<ArrayBuffer>);
  }
  return new Blob(chunks, { type });
}

/**
 * POST /uploads/file?ticket=...: stores the body as the ticket owner's file
 * and answers { storageId }, the same reply as a storage upload URL. If the
 * file can't be recorded after it was stored, it is deleted again, so no
 * stored file is ever left without an owner row.
 */
export async function handleUpload(deps: UploadDeps, request: Request): Promise<Response> {
  const token = new URL(request.url).searchParams.get("ticket");
  if (!token || token.length > 128) return reply(403, { error: "Upload link is missing or expired." });
  const declared = request.headers.get("content-length");
  if (declared !== null && !(Number(declared) <= MAX_UPLOAD_BYTES)) {
    return reply(413, { error: "File is too large." });
  }
  const userId = await deps.spend(token);
  if (!userId) return reply(403, { error: "Upload link is missing or expired." });
  const body = await readBounded(request, MAX_UPLOAD_BYTES);
  if (!body) return reply(413, { error: "File is too large." });
  const storageId = await deps.store(body);
  try {
    await deps.record(storageId, userId);
  } catch (error) {
    console.error("upload_record_failed", { storageId, error: String(error) });
    await deps.discard(storageId).catch((discardError: unknown) => {
      console.error("upload_discard_failed", { storageId, error: String(discardError) });
    });
    return reply(500, { error: "Upload failed. Try again." });
  }
  return reply(200, { storageId });
}

export const uploadFile = httpAction(async (ctx, request) =>
  handleUpload(
    {
      spend: (token) => ctx.runMutation(internal.uploads.ownership.spendTicket, { token }),
      store: (file) => ctx.storage.store(file),
      record: async (storageId, userId) => {
        await ctx.runMutation(internal.uploads.ownership.recordUpload, { storageId, userId });
      },
      discard: (storageId) => ctx.storage.delete(storageId),
    },
    request,
  ),
);

/** CORS preflight for the upload route; browsers send no credentials on it. */
export const uploadFileOptions = httpAction(async () => new Response(null, { status: 204, headers: CORS }));
