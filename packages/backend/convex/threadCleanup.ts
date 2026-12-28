import { PersistentTextStreaming, type StreamId } from "@convex-dev/persistent-text-streaming";
import { v, type Infer } from "convex/values";

import { components, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, type MutationCtx } from "./_generated/server";
import { deleteApprovalsForThread } from "./agentApprovals";
import { deleteDocumentBody, deleteHtmlBody } from "./artifactContent";
import { deleteQueuedForThread } from "./messageQueue";
import { clearCompactionSummary } from "./threadCompaction";
import { forgetDeletion } from "./threadDeletion";
import { releaseThreadFiles, threadFilesOf } from "./uploads/ownership";

/* Removes a chat of any size. Its own row goes first, in the mutation the
   person called: everything finds a chat through that row, so it is gone
   everywhere at once. What hung off it follows in the same transaction as
   far as that safely goes, and a scheduled mutation takes the rest. One
   chat can hold more than a transaction may read (16 MiB), and a delete
   counts the row it removes a second time. */

const persistentTextStreaming = new PersistentTextStreaming(components.persistentTextStreaming);

/** Rows taken at a time, up to 1 MiB each. */
const GROUP = 4;
/** No new group starts past this. Reading a group (4 MiB), checking its
 *  files (uploads/ownership.ts always leaves 4 MiB) and deleting it (4 MiB
 *  again) then still ends inside the 16 MiB. */
const BYTES_BEFORE_LAST_GROUP = 4 * 1024 * 1024;
/** Purging a reply schedules the removal of its streamed copy, and a
 *  mutation may schedule 1,000 functions. */
const WRITES_BEFORE_LAST_GROUP = 800;

const contentsArgs = v.object({
  threadId: v.id("threads"),
  /** Also take the uploaded files no other chat shows and the streamed copy
   *  of each reply. Incognito only: a plain delete keeps both. */
  purge: v.boolean(),
});
type Contents = Infer<typeof contentsArgs>;

export async function removeThread(ctx: MutationCtx, contents: Contents) {
  await ctx.db.delete(contents.threadId);
  await removeContents(ctx, contents);
}

export const removeRest = internalMutation({
  args: contentsArgs,
  returns: v.null(),
  handler: async (ctx, contents) => {
    await removeContents(ctx, contents);
    return null;
  },
});

async function removeContents(ctx: MutationCtx, contents: Contents) {
  const done =
    (await removeSmallRows(ctx, contents.threadId)) &&
    (await removeMessages(ctx, contents)) &&
    (await removeDocuments(ctx, contents.threadId)) &&
    (await removeHtml(ctx, contents.threadId));
  if (!done) await ctx.scheduler.runAfter(0, internal.threadCleanup.removeRest, contents);
}

async function hasRoom(ctx: MutationCtx) {
  const { bytesRead, documentsWritten } = await ctx.meta.getTransactionMetrics();
  return bytesRead.used < BYTES_BEFORE_LAST_GROUP && documentsWritten.used < WRITES_BEFORE_LAST_GROUP;
}

/** Removes group after group. False when the transaction filled up first. */
async function drain<Row>(
  ctx: MutationCtx,
  nextGroup: () => Promise<Row[]>,
  remove: (rows: Row[]) => Promise<void>,
) {
  while (await hasRoom(ctx)) {
    const rows = await nextGroup();
    if (rows.length === 0) return true;
    await remove(rows);
  }
  return false;
}

/** The queue goes before the messages: a file queued only here is no reason
 *  to keep it. Approval rows hold plaintext tool arguments. */
async function removeSmallRows(ctx: MutationCtx, threadId: Id<"threads">) {
  if (!(await hasRoom(ctx))) return false;
  await deleteQueuedForThread(ctx, threadId);
  await deleteApprovalsForThread(ctx, threadId);
  await clearCompactionSummary(ctx, threadId);
  await forgetDeletion(ctx, threadId);
  return true;
}

/** Newest first, so a reply still being written goes with the chat's row. */
function removeMessages(ctx: MutationCtx, { threadId, purge }: Contents) {
  return drain(
    ctx,
    () =>
      ctx.db
        .query("messages")
        .withIndex("by_thread_created_at", (q) => q.eq("threadId", threadId))
        .order("desc")
        .take(GROUP),
    async (messages) => {
      if (purge) {
        await releaseThreadFiles(ctx, threadId, threadFilesOf(messages));
        for (const message of messages) await deleteStreamedText(ctx, message);
      }
      for (const message of messages) await ctx.db.delete(message._id);
    },
  );
}

async function deleteStreamedText(ctx: MutationCtx, message: Doc<"messages">) {
  if (!message.streamId) return;
  try {
    await persistentTextStreaming.deleteStream(ctx, message.streamId as StreamId);
  } catch {
    // Already gone. The message still goes.
  }
}

function removeDocuments(ctx: MutationCtx, threadId: Id<"threads">) {
  return drain(
    ctx,
    () =>
      ctx.db
        .query("documents")
        .withIndex("by_thread", (q) => q.eq("threadId", threadId))
        .take(GROUP),
    async (documents) => {
      for (const document of documents) {
        await deleteDocumentBody(ctx, document);
        await ctx.db.delete(document._id);
      }
    },
  );
}

function removeHtml(ctx: MutationCtx, threadId: Id<"threads">) {
  return drain(
    ctx,
    () =>
      ctx.db
        .query("htmlArtifacts")
        .withIndex("by_thread", (q) => q.eq("threadId", threadId))
        .take(GROUP),
    async (pages) => {
      for (const page of pages) {
        await deleteHtmlBody(ctx, page);
        await ctx.db.delete(page._id);
      }
    },
  );
}
