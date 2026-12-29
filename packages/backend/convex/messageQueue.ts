import { ConvexError, v } from "convex/values";
import { recordPageOf } from "./appRecords/value";

import type { Doc, Id } from "./_generated/dataModel";
import { billingWorkspaceAtSend } from "./billing/workspace";
import {
  internalMutation,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { drainApprovalContinuation } from "./agentApprovals";
import { markWork } from "./hostApps/work";
import { ownKeyFor } from "./modelKeys/sentOn";
import { resolveSendModel } from "./models";
import { companyKeyChoiceForSend } from "./workspaceModelKeys/funding";
import {
  appendUserTurn,
  assertClientSendId,
  assertSendableContent,
  displayNameFromIdentity,
  findSentTurn,
  isThreadRunning,
  sentAsFields,
  userMessageRow,
  verifyMentions,
} from "./turns";
import {
  copiedRowFits,
  MAX_DOCUMENT_BYTES,
  messageRowBytes,
  newMessageRowProblem,
  QUEUED_TOO_LARGE_MESSAGE,
} from "./messageLimits";
import {
  attachmentValidator,
  integrationMentionValidator,
  sendOptionsValidator,
  skillMentionValidator,
} from "./validators";
import { mutation, query } from "./membership/guard";
import {
  claimUploads,
  clientAttachments,
  hasUncheckedSource,
  holdForQueue,
  markAttached,
  missingStoredFiles,
  recordFileThreads,
  releaseQueueHold,
  UPLOAD_UNAVAILABLE_MESSAGE,
  withoutClientSource,
} from "./uploads/ownership";
import { canUseThread, isBeingDeleted, type ThreadCapability } from "./sharing/threadAccess";

/* Messages queued behind a reply that's still being written.

   The queue lives here, in the database, and not in the tab that typed
   the message: replies are written by the deployment (W-134), so the tab
   might be on another thread, or closed, by the time this one is due.
   Every path that settles a reply — the stream handler, a Stop click, the
   watchdog — calls `drainQueuedMessages`, which sends the oldest waiting
   message the same way the composer would have. One message per settle:
   its own reply settles next, and the queue moves on from there. */

/* Enough for anyone typing ahead; a cap so a stuck thread can't collect
   an unbounded pile of turns to burn through the moment it unsticks. */
const MAX_QUEUED_PER_THREAD = 10;

async function currentUserId(ctx: QueryCtx | MutationCtx) {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) {
    throw new ConvexError("Not authenticated");
  }
  return identity.subject;
}

/* The queue stays owner only on purpose (design doc, section 4.1): queued
   rows are the owner's typed-ahead turns, drained later as the owner. So
   every caller asks for "manage", which sharing/threadAccess.ts never grants
   to anyone but the owner. */
async function ownedThread(
  ctx: QueryCtx | MutationCtx,
  threadId: Id<"threads">,
  capability: ThreadCapability = "manage",
) {
  const userId = await currentUserId(ctx);
  const thread = await ctx.db.get(threadId);
  if (!thread || !(await canUseThread(ctx, thread, userId, capability))) {
    throw new Error("Thread not found");
  }
  return { thread, userId };
}

function queuedFor(ctx: QueryCtx | MutationCtx, threadId: Id<"threads">) {
  return ctx.db
    .query("queuedMessages")
    .withIndex("by_thread_created_at", (q) => q.eq("threadId", threadId));
}

/* What the transcript draws for a waiting message. Attachments shed the
   storage pointers and extracted text — the card only names the file. */
function formatQueued(row: Doc<"queuedMessages">) {
  return {
    id: row._id,
    content: row.content,
    createdAt: row.createdAt,
    attachments: (row.attachments ?? []).map(({ id, name, size, type }) => ({
      id,
      name,
      size,
      type,
    })),
    model: row.options?.model ?? null,
  };
}

export const listForThread = query({
  args: { threadId: v.id("threads") },
  handler: async (ctx, { threadId }) => {
    await ownedThread(ctx, threadId);
    const rows = await queuedFor(ctx, threadId).take(MAX_QUEUED_PER_THREAD);
    return rows.map(formatQueued);
  },
});

export const enqueue = mutation({
  args: {
    threadId: v.id("threads"),
    content: v.string(),
    attachments: v.optional(v.array(attachmentValidator)),
    integrations: v.optional(v.array(integrationMentionValidator)),
    skills: v.optional(v.array(skillMentionValidator)),
    options: v.optional(sendOptionsValidator),
    /** The tab's own id for this enqueue, new on every call. A repeat of
     *  the same call (the Convex client re-sending it after a dropped
     *  connection) returns what the first one did and writes nothing: its
     *  queued id, with sentNow once a drain started its reply, or false if
     *  the drain failed it (failQueuedTurn). A second press is a second
     *  call with its own id, so this doesn't cover it. Optional: older tabs
     *  send none. */
    clientSendId: v.optional(v.string()),
    /** The person wrote this in the message box (messages.typed). */
    typed: v.optional(v.boolean()),
  },
  handler: async (
    ctx,
    { threadId, content, attachments: sentAttachments, integrations, skills, options, clientSendId, typed },
  ) => {
    assertClientSendId(clientSendId);
    // A file is its storage id only; a client url or data is never kept.
    const attachments = clientAttachments(sentAttachments);
    const { thread, userId } = await ownedThread(ctx, threadId);
    if (isBeingDeleted(thread)) throw new Error("Thread not found");
    if (clientSendId) {
      // Still waiting: the thread's queue is small (MAX_QUEUED_PER_THREAD).
      const waiting = await queuedFor(ctx, threadId).take(MAX_QUEUED_PER_THREAD);
      const queuedBefore = waiting.find(
        (row) => row.userId === userId && row.clientSendId === clientSendId,
      );
      if (queuedBefore) return { queuedId: queuedBefore._id, sentNow: false };
      // Already drained: its user row carries the id and the queued row it
      // came from. sentNow only if a reply really started; a turn the drain
      // failed (a gone file, a row too big) wrote a reply with no stream.
      const sent = await findSentTurn(ctx, userId, clientSendId, Date.now());
      if (sent && sent.userRow.threadId === threadId && sent.userRow.queuedFrom) {
        return { queuedId: sent.userRow.queuedFrom, sentNow: replyStarted(sent.reply) };
      }
    }
    assertSendableContent(content, attachments);
    // Every attached file must be the caller's own upload (uploads/ownership.ts).
    // Not marked attached yet: drain marks it when the turn really sends.
    // Held instead (below), so the sweep can't take it while it waits and
    // a lock or purge elsewhere can't delete it before it sends.
    await claimUploads(ctx, userId, (attachments ?? []).map((a) => a.storageId), { attach: false });
    // A locked chat's replies are written by the tab holding the key, and
    // nothing server-side can start one — so nothing server-side can wait
    // for one either.
    if (thread.lock) {
      throw new ConvexError("This chat is locked. Unlock it first.");
    }

    const waiting = await queuedFor(ctx, threadId).take(MAX_QUEUED_PER_THREAD);
    if (waiting.length >= MAX_QUEUED_PER_THREAD) {
      throw new ConvexError(
        `You can queue up to ${MAX_QUEUED_PER_THREAD} messages. Let the reply catch up first.`,
      );
    }

    const { mentions, skillMentions } = await verifyMentions(
      ctx,
      userId,
      integrations,
      skills,
    );
    const ownKey = await ownKeyFor(ctx, userId, options?.model);
    const companyKey = await companyKeyChoiceForSend(ctx, userId);
    const queued = {
      threadId,
      appRecordThreadId: recordPageOf(thread),
      userId,
      billingWorkspaceId: await billingWorkspaceAtSend(ctx, userId),
      content,
      attachments,
      ...(mentions ? { integrations: mentions } : {}),
      ...(skillMentions ? { skills: skillMentions } : {}),
      options,
      ...(companyKey === undefined ? {} : { companyKey }),
      // Captured now, while there's an identity to read it from: the drain
      // runs from a settle with no caller behind it.
      userName: await displayNameFromIdentity(ctx),
      ...(clientSendId ? { clientSendId } : {}),
      ...(typed ? { typed } : {}),
      ...(ownKey === undefined ? {} : { ownKey }),
      createdAt: Date.now(),
    };
    // The whole row against the send limit, mentions and all, so the turn
    // it becomes fits too.
    const tooBig = newMessageRowProblem(queued);
    if (tooBig) throw new ConvexError(tooBig);
    const queuedId = await ctx.db.insert("queuedMessages", queued);
    await markWork(ctx, queuedId);
    await holdForQueue(ctx, userId, storageIdsOf(attachments));

    // The reply may have finished between the composer's check and this
    // write — then there's nothing to wait for, and the message goes now.
    const sentNow = await drainQueuedMessages(ctx, threadId);
    return { queuedId, sentNow };
  },
});

export const remove = mutation({
  args: { queuedId: v.id("queuedMessages") },
  handler: async (ctx, { queuedId }) => {
    const userId = await currentUserId(ctx);
    const row = await ctx.db.get(queuedId);
    // Already sent, already removed or never theirs: nothing to take back.
    if (row?.userId !== userId) return null;
    await ctx.db.delete(queuedId);
    await releaseQueueHold(ctx, row.userId, storageIdsOf(row.attachments));
    return null;
  },
});

/** Every settle path calls this through the mutation that wrote the
 *  terminal status; the cron and the client's Stop go through here too. */
export const drain = internalMutation({
  args: { threadId: v.id("threads") },
  handler: async (ctx, { threadId }) => {
    return await drainQueuedMessages(ctx, threadId);
  },
});

/**
 * Send the oldest queued message, if the thread has nothing in flight.
 * Returns whether one went out. Safe to call from any settle, however many
 * times: a running reply (including the one this just started) means no-op.
 */
export async function drainQueuedMessages(
  ctx: MutationCtx,
  threadId: Id<"threads">,
): Promise<boolean> {
  // An approved agent action goes ahead of typed-ahead messages: the user
  // approved it while this reply was still being written.
  if (await drainApprovalContinuation(ctx, threadId)) return true;
  const queuedRow = await queuedFor(ctx, threadId).order("asc").first();
  if (!queuedRow) return false;

  const thread = await ctx.db.get(threadId);
  // Locked since it was queued: the server can't start this reply, and
  // the row would only ever sit here. Let it go.
  if (!thread || thread.lock) {
    await ctx.db.delete(queuedRow._id);
    await releaseQueueHold(ctx, queuedRow.userId, storageIdsOf(queuedRow.attachments));
    return false;
  }
  if (await isThreadRunning(ctx, threadId)) return false;

  await ctx.db.delete(queuedRow._id);
  // Queued before sends kept only storage ids (clientAttachments), a row
  // may still carry a client's `url` or `data`. Beside a storage id they
  // are dropped (the URL comes from storage when read); a file that is only
  // a link or inline bytes fails the turn below like a missing file, and is
  // never fetched.
  const next = {
    ...queuedRow,
    attachments: queuedRow.attachments?.map((attachment) =>
      attachment.storageId ? withoutClientSource(attachment) : attachment,
    ),
  };
  const unchecked = (next.attachments ?? []).filter(hasUncheckedSource).length;
  const fileIds = storageIdsOf(next.attachments);
  const now = Date.now();
  // Same resolution a fresh send gets: a catalog model removed while this
  // waited quietly rides as Auto rather than failing the turn.
  const model = await resolveSendModel(ctx.db, next.options?.model);
  // A file whose bytes are gone never rides silently: the turn fails with
  // the friendly UPLOAD_NOT_AVAILABLE text and no reply starts. Then the
  // next queued message gets its chance (nothing else will drain it).
  const missing = await missingStoredFiles(ctx, fileIds);
  if (missing.size > 0 || unchecked > 0) {
    await failQueuedTurn(ctx, next, missingFiles(next, missing), model, now);
    // After the message records this chat on the files, so it never frees them.
    await releaseQueueHold(ctx, next.userId, fileIds);
    return await drainQueuedMessages(ctx, threadId);
  }
  // Queued under the same limit, but by older code or with mentions that
  // grew the row: a row Convex would refuse fails the turn with a plain
  // message instead of throwing inside whatever settle is draining. Sized
  // with the send id it will carry, exactly as appendUserTurn writes it.
  // (A repeated enqueue still finds this turn once it is sent.)
  const sentAs = { clientSendId: next.clientSendId, queuedFrom: next._id, typed: next.typed };
  const row = userMessageRow({
    threadId,
    userId: next.userId,
    content: next.content,
    attachments: next.attachments,
    mentions: next.integrations,
    skillMentions: next.skills,
    now,
    appRecordThreadId: next.appRecordThreadId,
    sentAs,
    ...(next.companyKey === undefined ? {} : { companyKey: next.companyKey }),
  });
  if (!copiedRowFits(row)) {
    await failQueuedTurn(ctx, next, tooLargeFiles(next), model, now);
    await releaseQueueHold(ctx, next.userId, fileIds);
    return await drainQueuedMessages(ctx, threadId);
  }
  // Sent now, so the files are kept from here on (uploads/ownership.ts).
  await markAttached(ctx, next.userId, fileIds);
  await ctx.db.patch(threadId, { updatedAt: now, model });
  await appendUserTurn(ctx, {
    threadId,
    userId: next.userId,
    content: next.content,
    attachments: next.attachments,
    mentions: next.integrations,
    skillMentions: next.skills,
    options: next.options,
    model,
    userName: next.userName,
    now,
    copied: true,
    appRecordThreadId: next.appRecordThreadId,
    sentAs,
    queuedBillingWorkspace: { workspaceId: next.billingWorkspaceId },
    ownKey: next.ownKey,
    ...(next.companyKey === undefined ? {} : { companyKey: next.companyKey }),
  });
  // After the message records this chat on the files, so it never frees them.
  await releaseQueueHold(ctx, next.userId, fileIds);
  return true;
}

/** Thread deletion and the incognito purge take the queue with them. */
export async function deleteQueuedForThread(
  ctx: MutationCtx,
  threadId: Id<"threads">,
) {
  const rows = await queuedFor(ctx, threadId).take(MAX_QUEUED_PER_THREAD);
  for (const row of rows) {
    await ctx.db.delete(row._id);
    await releaseQueueHold(ctx, row.userId, storageIdsOf(row.attachments));
  }
}

function storageIdsOf(attachments: ReadonlyArray<{ storageId?: Id<"_storage"> }> | undefined) {
  return (attachments ?? []).map((attachment) => attachment.storageId);
}

/** Whether a drained turn's reply was started (appendUserTurn opens a
 *  stream for it) rather than written as failed by failQueuedTurn, which
 *  starts none. */
function replyStarted(reply: Doc<"messages"> | null): boolean {
  return reply?.streamId !== undefined;
}

type QueuedFailure = {
  code: string;
  /** The person's message keeps these attachments. */
  attachments: NonNullable<Doc<"queuedMessages">["attachments"]>;
  /** The failed reply's text. */
  reply: string;
  files: number;
};

/** A file whose bytes are gone, or that only ever named a link or inline
 *  bytes (hasUncheckedSource), shows as skipped, with no link. */
function missingFiles(next: Doc<"queuedMessages">, missing: ReadonlySet<Id<"_storage">>): QueuedFailure {
  const gone = (attachment: NonNullable<Doc<"queuedMessages">["attachments"]>[number]) =>
    hasUncheckedSource(attachment) || (attachment.storageId !== undefined && missing.has(attachment.storageId));
  return {
    code: "UPLOAD_NOT_AVAILABLE",
    attachments: (next.attachments ?? []).map((attachment) =>
      gone(attachment)
        ? {
            id: attachment.id,
            name: attachment.name,
            size: attachment.size,
            type: attachment.type,
            skippedReason: UPLOAD_UNAVAILABLE_MESSAGE,
          }
        : attachment,
    ),
    reply: UPLOAD_UNAVAILABLE_MESSAGE,
    files: (next.attachments ?? []).filter(gone).length,
  };
}

/** Too big to write whole: every file stays linked (its stored copy, if
 *  any), without the text read from it, and shows why. */
function tooLargeFiles(next: Doc<"queuedMessages">): QueuedFailure {
  const attachments = (next.attachments ?? []).map(({ id, name, size, type, storageId, url }) => ({
    id,
    name,
    size,
    type,
    ...(storageId ? { storageId } : {}),
    ...(url ? { url } : {}),
    skippedReason: QUEUED_TOO_LARGE_MESSAGE,
  }));
  return { code: "MESSAGE_TOO_LARGE", attachments, reply: QUEUED_TOO_LARGE_MESSAGE, files: attachments.length };
}

export const SHORTENED_NOTE = "\n\n[Shortened: this message was too long to save in full.]";

/** Longest link kept on a still-linked file once the row has to shrink. */
const MAX_KEPT_URL = 2048;

/**
 * The person's message for a queued turn that failed, always small enough to
 * write (MAX_DOCUMENT_BYTES, measured as Convex does). The files whose bytes
 * are gone are already stubs (missingFiles); every other file keeps its
 * stored copy for as long as the row can hold it. Degrades in steps until it
 * fits:
 *   1. the failure's attachments as they are;
 *   2. without the text read from the files (and any inline data);
 *   3. each still-linked file down to its link (id, name, size, type,
 *      storageId, a short url, the reason);
 *   4. those links kept and the body cut short with SHORTENED_NOTE;
 *   5. only then, as a last resort, every file as a stub with no stored
 *      copy, and the body cut short; and, if even the stubs don't leave
 *      room for that, no attachments at all.
 * A file the returned row doesn't link is not kept (failQueuedTurn marks
 * only the links it writes), so the sweep stays consistent with the row.
 */
export function failedQueuedUserRow(
  next: Pick<Doc<"queuedMessages">, "threadId" | "userId" | "content"> &
    Partial<Pick<Doc<"queuedMessages">, "_id" | "clientSendId" | "typed" | "appRecordThreadId">>,
  failure: Pick<QueuedFailure, "attachments" | "reply">,
  now: number,
) {
  const row = {
    threadId: next.threadId,
    userId: next.userId,
    role: "user" as const,
    ...(next.appRecordThreadId ? { appRecordThreadId: next.appRecordThreadId } : {}),
    content: next.content,
    attachments: failure.attachments,
    createdAt: now,
    updatedAt: now,
    // The send id rides on the row before it is sized, so every step
    // below counts it and the insert adds nothing.
    ...sentAsFields({ clientSendId: next.clientSendId, queuedFrom: next._id, typed: next.typed }),
  };
  if (copiedRowFits(row)) return row;
  const withoutText = failure.attachments.map(({ text: _text, data: _data, ...attachment }) => attachment);
  const textless = { ...row, attachments: withoutText };
  if (copiedRowFits(textless)) return textless;
  const stub = (attachment: (typeof failure.attachments)[number]) => ({
    id: attachment.id.slice(0, 64),
    name: attachment.name.slice(0, 200),
    size: attachment.size,
    type: attachment.type.slice(0, 100),
  });
  const links = failure.attachments.map((attachment) => ({
    ...stub(attachment),
    ...(attachment.storageId ? { storageId: attachment.storageId } : {}),
    ...(attachment.url && attachment.url.length <= MAX_KEPT_URL ? { url: attachment.url } : {}),
    skippedReason: (attachment.skippedReason ?? failure.reply).slice(0, 500),
  }));
  const linked = { ...row, attachments: links };
  if (copiedRowFits(linked)) return linked;
  const stubs = failure.attachments.map((attachment) => ({
    ...stub(attachment),
    skippedReason: failure.reply,
  }));
  // Cut short, the text isn't just what the person typed any more.
  const { typed: _typed, ...unmarked } = row;
  for (const attachments of [links, stubs, []]) {
    const shell = { ...unmarked, attachments, content: SHORTENED_NOTE };
    // Room left for the body, in UTF-8 bytes.
    const room = MAX_DOCUMENT_BYTES - messageRowBytes(shell);
    if (room < 0) continue;
    const kept = new TextDecoder()
      .decode(new TextEncoder().encode(next.content).subarray(0, room))
      .replace(/\uFFFD+$/, ""); // a character cut in half
    const shortened = { ...shell, content: kept + SHORTENED_NOTE };
    if (copiedRowFits(shortened)) return shortened;
  }
  return { ...unmarked, attachments: [], content: SHORTENED_NOTE.trim() };
}

/** The failed reply for a queued turn: always small, and if a reason were
 *  ever too long for a row, a plain fixed one instead. */
export function failedQueuedReplyRow(
  next: Pick<Doc<"queuedMessages">, "threadId" | "userId"> &
    Partial<Pick<Doc<"queuedMessages">, "clientSendId" | "appRecordThreadId">>,
  reply: string,
  model: string,
  now: number,
) {
  const row = {
    threadId: next.threadId,
    userId: next.userId,
    role: "assistant" as const,
    ...(next.appRecordThreadId ? { appRecordThreadId: next.appRecordThreadId } : {}),
    content: reply,
    status: "error" as const,
    model,
    createdAt: now + 1,
    updatedAt: now + 1,
    // Like appendUserTurn's reply, so a repeat of the enqueue finds this
    // one (findSentTurn) and not another turn's in the same millisecond.
    ...(next.clientSendId ? { clientSendId: next.clientSendId } : {}),
  };
  return copiedRowFits(row) ? row : { ...row, content: "This message could not be sent." };
}

/**
 * Writes a queued turn that can't send: the person's message (with the
 * failure's attachments, cut down until the row fits: failedQueuedUserRow)
 * and a failed reply carrying the failure's text. No reply is started.
 * Every row it writes is built and sized first, and nothing is written
 * until all of them fit, so it can't fail halfway (a mutation can't undo
 * part of itself): the drain always moves on to the next queued message.
 */
async function failQueuedTurn(
  ctx: MutationCtx,
  next: Doc<"queuedMessages">,
  failure: QueuedFailure,
  model: string,
  now: number,
) {
  console.warn("queued_turn_failed", {
    code: failure.code,
    threadId: next.threadId,
    files: failure.files,
  });
  // Built and sized before any write (both always fit by construction).
  const userRow = failedQueuedUserRow(next, failure, now);
  const replyRow = failedQueuedReplyRow(next, failure.reply, model, now);
  // Only the files the saved row still links are kept from here on.
  const kept = userRow.attachments.map((attachment) => ("storageId" in attachment ? attachment.storageId : undefined));
  await markAttached(ctx, next.userId, kept);
  await recordFileThreads(ctx, next.threadId, kept);
  await ctx.db.patch(next.threadId, { updatedAt: now, model });
  await ctx.db.insert("messages", userRow);
  await ctx.db.insert("messages", replyRow);
}
