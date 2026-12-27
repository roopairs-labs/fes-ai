import { components } from "../../../convex/_generated/api";
import type { Doc, Id } from "../../../convex/_generated/dataModel";
import type { MutationCtx } from "../../../convex/_generated/server";
import { NOW, type Side } from "./world";

const { createStream, addChunk } = components.persistentTextStreaming.lib;

/** A stored file, and the row that says whose it is and which chats show it. */
export async function addFile(ctx: MutationCtx, { me }: Side, text: string, shownIn: Id<"threads">[]) {
  const storageId = await ctx.storage.store(new Blob([text], { type: "image/jpeg" }));
  const attachedAt = shownIn.length > 0 ? NOW : undefined;
  await ctx.db.insert("uploads", { storageId, userId: me.userId, claimedAt: NOW, attachedAt, threadIds: shownIn });
  return storageId;
}

export const photo = (storageId: Id<"_storage">) =>
  ({ id: "photo", name: "condenser.jpg", size: 24, type: "image/jpeg", storageId }) as const;

/** The text of a reply, which is kept apart from its row while it is being written. */
async function write(ctx: MutationCtx, text: string): Promise<string> {
  const streamId = await ctx.runMutation(createStream, {});
  await ctx.runMutation(addChunk, { streamId, text, final: false });
  return streamId;
}

/** A reply that is still being written. */
export async function addRunningReply(ctx: MutationCtx, { tag, me }: Side, threadId: Id<"threads">) {
  const streamId = await write(ctx, `Then the motor at ${tag}`);
  const running = await ctx.db.insert("messages", {
    threadId, userId: me.userId, role: "assistant", content: "", status: "streaming", streamId, createdAt: NOW, updatedAt: NOW,
  });
  return { running, streamId };
}

/** A document or a visual made in a chat. Both keep their text in a row of its own. */
export async function addDocument(ctx: MutationCtx, { tag, me }: Side, threadId: Id<"threads">, fields: Partial<Doc<"documents">> = {}) {
  return await ctx.db.insert("documents", {
    threadId, userId: me.userId, updatedAt: NOW, title: `Checklist for ${tag}`, status: "complete", hasContent: true, ...fields,
    contentId: await ctx.db.insert("documentContents", { content: `Check the fan at ${tag}.` }),
  });
}

export async function addPage(ctx: MutationCtx, { tag, me }: Side, threadId: Id<"threads">, fields: Partial<Doc<"htmlArtifacts">> = {}) {
  return await ctx.db.insert("htmlArtifacts", {
    threadId, userId: me.userId, updatedAt: NOW, title: `Chart for ${tag}`, kind: "full", status: "complete", hasContent: true, ...fields,
    contentId: await ctx.db.insert("htmlArtifactContents", { content: `<p>Fan at ${tag}</p>` }),
  });
}

/**
 * Two exchanges with everything a chat can hold: a file, a document, a page, a
 * picture and an open question. The second reply is still being written.
 */
export async function fillChat(ctx: MutationCtx, side: Side, threadId: Id<"threads">) {
  const { tag, me } = side;
  const mine = { threadId, userId: me.userId, updatedAt: NOW };
  const say = (role: "user" | "assistant", content: string, fields: Partial<Doc<"messages">> = {}) =>
    ctx.db.insert("messages", { ...mine, role, content, createdAt: NOW, ...fields });

  const sentAs = `first-send-from-${tag}`;
  const question = await say("user", `It reads 50F, says ${tag}.`, {
    clientSendId: sentAs, attachments: [photo(await addFile(ctx, side, `Condenser at ${tag}`, [threadId]))],
  });
  const document = await addDocument(ctx, side, threadId);
  const page = await addPage(ctx, side, threadId);
  const picture = await addFile(ctx, side, `Picture for ${tag}`, [threadId]);
  const reply = await say("assistant", `Check the fan, ${tag}.`, {
    clientSendId: sentAs, status: "complete", usageCost: 0.02, streamId: await write(ctx, `Check the fan, ${tag}.`),
    phases: [
      { kind: "document", documentId: document, ok: true },
      { kind: "html", htmlId: page, ok: true },
      { kind: "image", images: [(await ctx.storage.getUrl(picture))!], storageIds: [picture], ok: true },
      { kind: "question", questions: [{ id: "fan", prompt: "Is the fan turning?", type: "text" }] },
    ],
  });
  for (const file of [document, page]) await ctx.db.patch(file, { createdByMessageId: reply });

  const followUp = await say("user", `It is not turning, says ${tag}.`);
  return { sentAs, question, reply, document, page, picture, followUp, ...(await addRunningReply(ctx, side, threadId)) };
}
