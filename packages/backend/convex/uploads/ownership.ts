import { v } from "convex/values";

import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { httpAction, internalMutation, type ActionCtx, type MutationCtx } from "../_generated/server";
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
   - Server-made files (generated images) are stored together with their
     pending row in one mutation (storeServerFile), or, above
     INLINE_STORE_MAX_BYTES, registered right after storing. The upload route
     can't store in a mutation (its 20 MiB cap is over a mutation's 16 MiB
     file limit), so when recording fails it writes a sweepable row
     (recordOrphanUpload) before discarding the bytes.
   - claimUploads, run wherever a client names a storage id: the file must
     have an uploads row naming the caller. A row never attached must be used
     within UPLOAD_CLAIM_WINDOW_MS; after that it is an orphan (sweep below).
     A file with no row (stored before this shipped) is refused; flows that
     reuse a file already in the caller's chat (edit, retry, branch) don't
     claim, so they keep working.
   - Deletes (purge, lock, replaced logos, removed listings) never delete a
     file recorded as someone else's. A lock or incognito purge also keeps a
     file another chat still shows (a branch copy, a re-send): rows list the
     chats holding the file (recordFileThreads) and releaseThreadFiles checks
     them, within bounds, before deleting.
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

/** Server-made files up to this size are stored in the same mutation that
 *  writes their row (a mutation may store 16 MiB in total). */
export const INLINE_STORE_MAX_BYTES = 8 * 1024 * 1024;

/** A file put in more chats than this stops being tracked per chat, and a
 *  lock or purge never deletes it. */
export const MAX_TRACKED_THREADS = 50;
/** Bounds on releaseThreadFiles' reference check. Past any of them it keeps
 *  the files it couldn't clear. */
export const REF_SCAN_MAX_THREADS = 50;
export const REF_SCAN_MAX_MESSAGES = 2000;
/** Read budget the check always leaves the transaction: it reads in batches
 *  of REF_SCAN_BATCH and starts a batch only while the reserve plus a whole
 *  batch of largest-possible documents (1 MiB each) is still left. */
export const REF_SCAN_READ_RESERVE = 4 * 1024 * 1024;
export const REF_SCAN_BATCH = 4;
const MAX_DOCUMENT_BYTES = 1024 * 1024;
const REF_SCAN_DOCUMENTS_RESERVE = 1000;
/** Chats of the owner read to find the branches of a chat whose files
 *  predate tracking. More than this and those files are kept. */
export const LINEAGE_SCAN_MAX_THREADS = 500;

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
 * which marks the row so the orphan sweep leaves it alone. `branding: true`
 * for an integration or skill logo or banner: the row is flagged so a lock
 * or purge of a chat that also shows the file never deletes it.
 */
export async function claimUploads(
  ctx: MutationCtx,
  userId: string,
  storageIds: ReadonlyArray<Id<"_storage"> | undefined>,
  { attach = true, branding = false }: { attach?: boolean; branding?: boolean } = {},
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
    if (branding && !row.branding) await ctx.db.patch(row._id, { branding: true });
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
      await ctx.db.insert("uploads", {
        storageId,
        userId,
        claimedAt: now,
        threadIds: [],
        ...(attached ? { attachedAt: now } : {}),
      });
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

/**
 * Stores server-made bytes and writes their pending row (attachedAt unset)
 * in one transaction, so no stored copy is ever left without a row the
 * orphan sweep can see, even if the message it was made for is gone by the
 * time it would land. At most INLINE_STORE_MAX_BYTES per call.
 */
export async function storeServerFile(ctx: MutationCtx, userId: string, file: Blob): Promise<Id<"_storage">> {
  const storageId = await ctx.storage.store(file);
  await ctx.db.insert("uploads", { storageId, userId, claimedAt: Date.now(), threadIds: [] });
  return storageId;
}

/**
 * For actions: stores a server-made file as `userId`'s pending file. Up to
 * INLINE_STORE_MAX_BYTES the bytes and the row are written in one mutation;
 * a bigger file is stored first and registered in the very next call.
 */
export async function storeServerFileFromAction(
  ctx: Pick<ActionCtx, "storage" | "runMutation">,
  userId: string,
  file: Blob,
): Promise<Id<"_storage">> {
  if (file.size <= INLINE_STORE_MAX_BYTES) {
    return await ctx.runMutation(internal.uploads.ownership.storeServerFileInternal, {
      userId,
      bytes: await file.arrayBuffer(),
      contentType: file.type,
    });
  }
  return await storeThenRegister(ctx, userId, file, async (storageId) => {
    await ctx.runMutation(internal.uploads.ownership.registerServerFilesInternal, { userId, storageIds: [storageId] });
    return storageId;
  });
}

/**
 * For a file too big to store in a mutation: stores it, then runs
 * `register` (which writes its row). If `register` throws, does what the
 * upload route does: writes an already-expired row for `userId`
 * (recordOrphanUpload, so the sweep finds the file) and then deletes the
 * bytes, both best effort, and rethrows.
 */
export async function storeThenRegister<R>(
  ctx: Pick<ActionCtx, "storage" | "runMutation">,
  userId: string,
  file: Blob,
  register: (storageId: Id<"_storage">) => Promise<R>,
): Promise<R> {
  const storageId = await ctx.storage.store(file);
  try {
    return await register(storageId);
  } catch (error) {
    console.error("server_file_register_failed", { storageId, error: String(error) });
    await ctx
      .runMutation(internal.uploads.ownership.recordOrphanUpload, { storageId, userId })
      .catch((orphanError: unknown) => {
        console.error("server_file_orphan_record_failed", { storageId, error: String(orphanError) });
      });
    await ctx.storage.delete(storageId).catch((discardError: unknown) => {
      console.error("server_file_discard_failed", { storageId, error: String(discardError) });
    });
    throw error;
  }
}

/**
 * Notes that a message in `threadId` now carries these files (a send, a
 * branch copy, a generated image), so a lock or purge in another chat keeps
 * their bytes. Any owner: this records where a file is shown, not who may
 * use it. Rows from before tracking, and files with no row, are skipped.
 */
export async function recordFileThreads(
  ctx: MutationCtx,
  threadId: Id<"threads">,
  storageIds: ReadonlyArray<Id<"_storage"> | undefined>,
): Promise<void> {
  for (const storageId of new Set(storageIds)) {
    if (!storageId) continue;
    const row = await uploadRow(ctx, storageId);
    if (!row?.threadIds || row.threadsOverflow || row.threadIds.includes(threadId)) continue;
    if (row.threadIds.length >= MAX_TRACKED_THREADS) {
      await ctx.db.patch(row._id, { threadsOverflow: true });
    } else {
      await ctx.db.patch(row._id, { threadIds: [...row.threadIds, threadId] });
    }
  }
}

type FileRefMessage = {
  userId: string;
  attachments?: ReadonlyArray<{ storageId?: Id<"_storage"> }>;
  phases?: ReadonlyArray<{ kind: string; images?: ReadonlyArray<string>; storageIds?: ReadonlyArray<Id<"_storage">> }>;
};

/** The stored files a message shows: its attachments and the generated
 *  images in its image phases. `unknownImages`: an image phase written
 *  before phases carried storage ids, so which files it shows is unknown. */
export function messageFileRefs(message: FileRefMessage) {
  const ids: Id<"_storage">[] = [];
  let unknownImages = false;
  for (const attachment of message.attachments ?? []) {
    if (attachment.storageId) ids.push(attachment.storageId);
  }
  for (const phase of message.phases ?? []) {
    if (phase.kind !== "image") continue;
    if (phase.storageIds) ids.push(...phase.storageIds);
    else if ((phase.images?.length ?? 0) > 0) unknownImages = true;
  }
  return { ids, unknownImages };
}

/** Every stored file a chat's messages show, with the userId of the message
 *  showing it: the input releaseThreadFiles takes for a lock or purge. */
export function threadFilesOf(messages: ReadonlyArray<FileRefMessage>) {
  return messages.flatMap((message) =>
    messageFileRefs(message).ids.map((storageId) => ({ userId: message.userId, storageId })),
  );
}

/** Whether a batch of `documents` more can be read and still leave the
 *  transaction REF_SCAN_READ_RESERVE bytes (and some documents) to read. */
async function hasReadRoom(ctx: MutationCtx, documents: number): Promise<boolean> {
  const { bytesRead, documentsRead } = await ctx.meta.getTransactionMetrics();
  return (
    bytesRead.remaining >= REF_SCAN_READ_RESERVE + documents * MAX_DOCUMENT_BYTES &&
    documentsRead.remaining >= REF_SCAN_DOCUMENTS_RESERVE + documents
  );
}

/**
 * Reads one index range in key order, REF_SCAN_BATCH documents at a time,
 * checking the read budget before each batch (hasReadRoom). `fetch(from, n)`
 * returns the first n documents with key >= from (all of the range when
 * from is undefined); documents sharing the last key are skipped by count,
 * since the index orders them the same way each time. Null when the budget
 * or `limit` stops it before the end.
 */
async function readRange<D>(
  ctx: MutationCtx,
  fetch: (from: number | undefined, count: number) => Promise<D[]>,
  keyOf: (doc: D) => number,
  limit: number,
): Promise<D[] | null> {
  const out: D[] = [];
  let from: number | undefined;
  let seenAtFrom = 0;
  for (;;) {
    const count = REF_SCAN_BATCH + seenAtFrom;
    if (!(await hasReadRoom(ctx, count))) return null;
    const batch = await fetch(from, count);
    out.push(...batch.slice(seenAtFrom));
    if (out.length > limit) return null;
    if (batch.length < count) return out;
    from = keyOf(batch[batch.length - 1]);
    seenAtFrom = 0;
    for (let i = out.length - 1; i >= 0 && keyOf(out[i]) === from; i -= 1) seenAtFrom += 1;
  }
}

/** The stored files each chat's messages show. `scanned` lists the chats
 *  read to the end (or gone); `complete` is false when a bound cut it short;
 *  `unknownIn` lists the chats with an image phase that names no storage
 *  ids (written before phases carried them), which may show any image. */
async function scanThreadFiles(ctx: MutationCtx, threadIds: ReadonlyArray<Id<"threads">>) {
  const found = new Map<Id<"threads">, Set<Id<"_storage">>>();
  const scanned = new Set<Id<"threads">>();
  let read = 0;
  let complete = true;
  const unknownIn = new Set<Id<"threads">>();
  for (const threadId of threadIds) {
    if (scanned.size >= REF_SCAN_MAX_THREADS || !(await hasReadRoom(ctx, 1))) {
      complete = false;
      break;
    }
    if (!(await ctx.db.get(threadId))) {
      scanned.add(threadId);
      continue;
    }
    const messages = await readRange(
      ctx,
      (from, count) =>
        ctx.db
          .query("messages")
          .withIndex("by_thread_created_at", (q) => {
            const thread = q.eq("threadId", threadId);
            return from === undefined ? thread : thread.gte("createdAt", from);
          })
          .take(count),
      (message) => message.createdAt,
      REF_SCAN_MAX_MESSAGES - read,
    );
    if (!messages) {
      complete = false;
      break;
    }
    read += messages.length;
    const ids = new Set<Id<"_storage">>();
    for (const message of messages) {
      const refs = messageFileRefs(message);
      for (const id of refs.ids) ids.add(id);
      if (refs.unknownImages) unknownIn.add(threadId);
    }
    found.set(threadId, ids);
    scanned.add(threadId);
  }
  return { found, scanned, complete, unknownIn };
}

/**
 * The other chats in `threadId`'s branch family (its branch sources, and
 * every branch of them or of it), for files that predate tracking. Reads
 * all of the owner's chats; `complete` only when that read finished and no
 * chat names a branch source that is gone, since a deleted source could
 * have linked a surviving branch to this family.
 */
async function branchFamily(ctx: MutationCtx, threadId: Id<"threads">) {
  const incomplete = { threadIds: [] as Id<"threads">[], complete: false };
  const start = await ctx.db.get(threadId);
  if (!start) return incomplete;
  const owned = await readRange(
    ctx,
    (from, count) =>
      ctx.db
        .query("threads")
        .withIndex("by_user_updated_at", (q) => {
          const mine = q.eq("userId", start.userId);
          return from === undefined ? mine : mine.gte("updatedAt", from);
        })
        .take(count),
    (thread) => thread.updatedAt,
    LINEAGE_SCAN_MAX_THREADS,
  );
  if (!owned) return incomplete;
  const byId = new Map(owned.map((thread) => [thread._id, thread]));
  if (!byId.has(threadId)) return incomplete;
  const gap = owned.some((thread) => thread.branchedFromThreadId && !byId.has(thread.branchedFromThreadId));
  const family = new Set<Id<"threads">>([threadId]);
  for (let source = start.branchedFromThreadId; source && !family.has(source); ) {
    family.add(source);
    source = byId.get(source)?.branchedFromThreadId;
  }
  for (let grew = true; grew; ) {
    grew = false;
    for (const thread of owned) {
      if (thread.branchedFromThreadId && family.has(thread.branchedFromThreadId) && !family.has(thread._id)) {
        family.add(thread._id);
        grew = true;
      }
    }
  }
  family.delete(threadId);
  return { threadIds: [...family].filter((id) => byId.has(id)), complete: !gap };
}

/** The integration or skill whose logo or banner is being replaced,
 *  cleared or removed, and which of its fields stop naming the file. */
export type BrandingDrop = {
  id: Id<"integrations"> | Id<"skills">;
  fields: ReadonlyArray<"logoId" | "bannerId">;
};

/**
 * A logo or banner is being replaced, cleared or removed. Deletes the file
 * (bytes and row) only when it is `userId`'s recorded upload, no other of
 * their integrations or skills uses it, and no chat still shows it (its
 * row's threadIds, checked like a lock: releaseThreadFiles). Otherwise it
 * clears the branding flag once nothing else brands with it and keeps the
 * file. A file with no row, or one recorded before chats were tracked
 * (no threadIds), is kept: nothing proves no chat shows it.
 */
export async function releaseBrandingFile(
  ctx: MutationCtx,
  userId: string,
  storageId: Id<"_storage">,
  dropping: BrandingDrop,
): Promise<void> {
  const row = await uploadRow(ctx, storageId);
  if (!row || row.userId !== userId) return;
  const stillBranding = await brandingFilesOf(ctx, userId, dropping);
  if (!stillBranding || stillBranding.has(storageId)) return;
  if (!row.threadIds || row.threadsOverflow) {
    await ctx.db.patch(row._id, { branding: undefined });
    return;
  }
  const scan = await scanThreadFiles(ctx, row.threadIds);
  const stored = await ctx.db.system.get(storageId);
  const maybeImage = !stored?.contentType || stored.contentType.startsWith("image/");
  const mayShow = (id: Id<"threads">) =>
    Boolean(scan.found.get(id)?.has(storageId)) || (maybeImage && scan.unknownIn.has(id));
  const unchecked = row.threadIds.some((id) => !scan.scanned.has(id));
  if (unchecked || row.threadIds.some(mayShow)) {
    await ctx.db.patch(row._id, {
      branding: undefined,
      threadIds: row.threadIds.filter((id) => !scan.scanned.has(id) || mayShow(id)),
    });
    return;
  }
  await ctx.db.delete(row._id);
  if (stored) await ctx.storage.delete(storageId);
}

/** Storage ids `userId`'s own integrations and skills use as a logo or
 *  banner, for rows recorded before the branding flag. Null when the read
 *  budget stops it first (the caller keeps the file). Claims only accept a
 *  caller's own upload, so a recorded file can brand only its owner's rows. */
async function brandingFilesOf(ctx: MutationCtx, userId: string, except?: BrandingDrop) {
  const ids = new Set<Id<"_storage">>();
  for (const table of ["integrations", "skills"] as const) {
    const rows = await readRange(
      ctx,
      (from, count) =>
        ctx.db
          .query(table)
          .withIndex("by_user", (q) => {
            const mine = q.eq("userId", userId);
            return from === undefined ? mine : mine.gte("_creationTime", from);
          })
          .take(count),
      (row) => row._creationTime,
      LINEAGE_SCAN_MAX_THREADS,
    );
    if (!rows) return null;
    for (const row of rows) {
      const dropped = row._id === except?.id ? except.fields : [];
      if (row.logoId && !dropped.includes("logoId")) ids.add(row.logoId);
      if (row.bannerId && !dropped.includes("bannerId")) ids.add(row.bannerId);
    }
  }
  return ids;
}

/**
 * Lets go of the files a lock or incognito purge strips from `threadId`
 * (`files`: threadFilesOf its messages). A file is deleted, bytes and row,
 * only when it has an uploads row naming one of those userIds, is not an
 * integration or skill logo or banner, and no other chat still shows it (an
 * attachment or an image phase). Otherwise only this chat's reference is
 * dropped. A file with no row is never deleted here: nothing proves whose
 * it is (before upload records, a client could name any id). A tracked file (row with
 * threadIds) is checked against the chats its row lists. A file from before
 * tracking is checked against the chat's branch family and kept unless that
 * check is provably complete: every owner chat read, no branch gap, every
 * family chat read, and (for an image) no family chat with an image phase
 * from before phases carried storage ids. A legacy file re-sent into an
 * unrelated chat is not seen (convex-standard section 8). Anything the
 * check can't clear within its bounds is kept.
 */
export async function releaseThreadFiles(
  ctx: MutationCtx,
  threadId: Id<"threads">,
  files: ReadonlyArray<{ userId: string; storageId?: Id<"_storage"> }>,
): Promise<void> {
  const holders = new Map<Id<"_storage">, Set<string>>();
  for (const { userId, storageId } of files) {
    if (!storageId) continue;
    holders.set(storageId, (holders.get(storageId) ?? new Set<string>()).add(userId));
  }
  const plans: { storageId: Id<"_storage">; row: Doc<"uploads">; others?: Id<"threads">[] }[] = [];
  const candidates = new Set<Id<"threads">>();
  let lineage: { threadIds: Id<"threads">[]; complete: boolean } | null = null;
  const branding = new Map<string, Set<Id<"_storage">> | null>();
  for (const [storageId, userIds] of holders) {
    const row = await uploadRow(ctx, storageId);
    // No row (unproven owner), someone else's file, or one in too many chats
    // to track: never deleted here.
    if (!row || !userIds.has(row.userId) || row.threadsOverflow) continue;
    if (row.branding) {
      // A logo or banner: kept. This chat no longer shows it.
      if (row.threadIds?.includes(threadId)) {
        await ctx.db.patch(row._id, { threadIds: row.threadIds.filter((id) => id !== threadId) });
      }
      continue;
    }
    if (row.threadIds) {
      const others = row.threadIds.filter((id) => id !== threadId);
      for (const id of others) candidates.add(id);
      plans.push({ storageId, row, others });
    } else {
      // Recorded before tracking and before the branding flag.
      if (!branding.has(row.userId)) branding.set(row.userId, await brandingFilesOf(ctx, row.userId));
      const used = branding.get(row.userId);
      if (!used || used.has(storageId)) {
        if (used) await ctx.db.patch(row._id, { branding: true });
        continue;
      }
      lineage ??= await branchFamily(ctx, threadId);
      // Unprovable: kept, and nothing more to read for it.
      if (!lineage.complete) continue;
      for (const id of lineage.threadIds) candidates.add(id);
      plans.push({ storageId, row });
    }
  }
  if (plans.length === 0) return;
  candidates.delete(threadId);
  const scan = await scanThreadFiles(ctx, [...candidates]);
  const shownElsewhere = (storageId: Id<"_storage">) =>
    [...scan.found.values()].some((ids) => ids.has(storageId));

  for (const { storageId, row, others } of plans) {
    const stored = await ctx.db.system.get(storageId);
    const maybeImage = !stored?.contentType || stored.contentType.startsWith("image/");
    // A chat that still shows it, or may (an image phase naming no files).
    const mayShow = (id: Id<"threads">) =>
      Boolean(scan.found.get(id)?.has(storageId)) || (maybeImage && scan.unknownIn.has(id));
    if (others) {
      const unchecked = others.some((id) => !scan.scanned.has(id));
      if (unchecked || shownElsewhere(storageId) || others.some(mayShow)) {
        // Keep it. Drop this chat, and chats read to the end without it.
        await ctx.db.patch(row._id, {
          threadIds: others.filter((id) => !scan.scanned.has(id) || mayShow(id)),
        });
        continue;
      }
    } else if (shownElsewhere(storageId) || !scan.complete || (maybeImage && scan.unknownIn.size > 0)) {
      continue;
    }
    await ctx.db.delete(row._id);
    if (stored) await ctx.storage.delete(storageId);
  }
}

/** Internal: storeServerFile for actions (storeServerFileFromAction). */
export const storeServerFileInternal = internalMutation({
  args: { userId: v.string(), bytes: v.bytes(), contentType: v.string() },
  returns: v.id("_storage"),
  handler: async (ctx, { userId, bytes, contentType }) =>
    await storeServerFile(ctx, userId, new Blob([bytes], contentType ? { type: contentType } : {})),
});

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
      await ctx.db.insert("uploads", { storageId, userId, claimedAt: Date.now(), threadIds: [] });
    }
    return null;
  },
});

/**
 * Internal: the upload route stored a file it then couldn't record. Writes a
 * row the next sweep deletes (claimed at 0, so already past the claim window
 * and never claimable), before the route tries to discard the bytes. If the
 * discard fails too, the sweep still finds the file. No seat check: the row
 * grants nothing.
 */
export const recordOrphanUpload = internalMutation({
  args: { storageId: v.id("_storage"), userId: v.string() },
  returns: v.null(),
  handler: async (ctx, { storageId, userId }) => {
    if (!(await uploadRow(ctx, storageId))) {
      await ctx.db.insert("uploads", { storageId, userId, claimedAt: 0, threadIds: [] });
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
  /** Writes a sweepable row for a stored file that couldn't be recorded. */
  orphan(storageId: Id<"_storage">, userId: string): Promise<void>;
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
 * file can't be recorded after it was stored, a row the sweep deletes is
 * written first and then the bytes are discarded, so a failed discard still
 * leaves nothing the sweep can't see.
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
    await deps.orphan(storageId, userId).catch((orphanError: unknown) => {
      console.error("upload_orphan_record_failed", { storageId, error: String(orphanError) });
    });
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
      orphan: async (storageId, userId) => {
        await ctx.runMutation(internal.uploads.ownership.recordOrphanUpload, { storageId, userId });
      },
      discard: (storageId) => ctx.storage.delete(storageId),
    },
    request,
  ),
);

/** CORS preflight for the upload route; browsers send no credentials on it. */
export const uploadFileOptions = httpAction(async () => new Response(null, { status: 204, headers: CORS }));
