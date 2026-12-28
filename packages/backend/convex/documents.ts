import { ConvexError, v } from "convex/values";

import type { Doc } from "./_generated/dataModel";
import { internalMutation, type MutationCtx } from "./_generated/server";
import { plainDashesAfter } from "./inference/plainDashes";
import { mergeText } from "./inference/textMerge";
import { assertOpenAttempt, attemptStreamId, isOpenAttempt } from "./inference/replyAttempt";
import {
  applyFindReplaceEdits,
  findReplaceEditValidator,
} from "./inference/textMatch";
import {
  createDocumentBody,
  readDocumentBody,
  setDocumentBody,
} from "./artifactContent";
import { assertStillAllowed, isStillAllowed, mutation, query } from "./membership/guard";
import { liveParentThread, requireLiveParentThread } from "./artifactParent";
import { isBeingDeleted } from "./sharing/threadAccess";
import { fileNameLine } from "./listingText";

/** A single targeted edit: replace one exact, unique snippet with another. */
export const documentEditValidator = findReplaceEditValidator;

// 12 chars over a 31-symbol alphabet ≈ 59 bits — these are unauthenticated
// public tokens (the only gate on /doc/{shortId}), so the space must be far
// too large to brute-force or scrape. Matches the htmlArtifacts and thread
// share tokens (convex/html.ts, convex/threads.ts).
const SHORT_ID_LENGTH = 12;
// Unambiguous alphabet (no 0/O/1/l/I) so share tokens are easy to read/type.
const SHORT_ID_ALPHABET = "23456789abcdefghjkmnpqrstuvwxyz";

function randomToken(length: number): string {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  let id = "";
  for (let i = 0; i < length; i += 1) {
    id += SHORT_ID_ALPHABET[bytes[i] % SHORT_ID_ALPHABET.length];
  }
  return id;
}

/** A public share token not already taken (widens on the rare clash). Also
 * used by threads.ts when branching/forking deep-copies document rows. */
export async function uniqueDocumentShortId(ctx: MutationCtx): Promise<string> {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const id = randomToken(SHORT_ID_LENGTH);
    const existing = await ctx.db
      .query("documents")
      .withIndex("by_short_id", (q) => q.eq("shortId", id))
      .first();
    if (!existing) return id;
  }
  return randomToken(SHORT_ID_LENGTH + 3);
}

/**
 * The live row behind a document card / the panel editor. Auth-scoped: a user
 * only ever reads their own documents. Returns null when it's gone (e.g. the
 * thread was deleted) so the panel can close gracefully.
 */
export const getDocument = query({
  args: { documentId: v.id("documents") },
  handler: async (ctx, { documentId }) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new ConvexError("Not authenticated");

    const doc = await ctx.db.get(documentId);
    if (!doc || doc.userId !== identity.subject) return null;
    // Gone with its chat (artifactParent.ts).
    const parent = await liveParentThread(ctx, doc.threadId, doc.userId);
    if (!parent) return null;
    // The body lives in its own row now; the panel still wants one object.
    // shortId null: an incognito chat's link never opens, so the panel
    // offers no Copy link and doesn't try to mint one.
    return {
      ...doc,
      content: await readDocumentBody(ctx, doc),
      ...(parent.incognito ? { shortId: null } : {}),
    };
  },
});

/**
 * Public read for a shared document by its short token — powers
 * {site}/doc/{shortId}. Deliberately UNAUTHENTICATED: the token is the gate,
 * so anyone with the link can view it. Returns only what the share page needs
 * (title/content), and only for a completed, non-empty document, so
 * in-progress or empty ones are never exposed.
 */
export const getSharedDocument = query({
  args: { shortId: v.string() },
  handler: async (ctx, { shortId }) => {
    const doc = await ctx.db
      .query("documents")
      .withIndex("by_short_id", (q) => q.eq("shortId", shortId))
      .first();
    if (!doc || doc.status === "streaming") return null;
    // Only while its chat exists and isn't incognito (artifactParent.ts).
    const parent = await liveParentThread(ctx, doc.threadId, doc.userId);
    if (!parent || parent.incognito || isBeingDeleted(parent)) return null;
    const content = await readDocumentBody(ctx, doc);
    if (!content.trim()) return null;
    return {
      title: doc.title,
      content,
      format: doc.format ?? "markdown",
      ...(doc.fileName ? { fileName: doc.fileName } : {}),
      ...(doc.language ? { language: doc.language } : {}),
    };
  },
});

/**
 * Mint a share token for a document that predates them (new rows get one at
 * creation). Owner-only; a no-op returning the existing token once minted, so
 * the panel can call it blindly on open.
 */
export const ensureDocumentShareId = mutation({
  args: { documentId: v.id("documents") },
  handler: async (ctx, { documentId }) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new ConvexError("Not authenticated");

    const doc = await ctx.db.get(documentId);
    if (!doc || doc.userId !== identity.subject) {
      throw new Error("Document not found");
    }
    // Checked before handing back an existing token: no link for a document
    // whose chat is gone or incognito (the panel treats this as best-effort).
    const parent = await liveParentThread(ctx, doc.threadId, doc.userId);
    if (!parent) throw new Error("Document not found");
    if (parent.incognito) {
      throw new ConvexError("You cannot share an incognito chat.");
    }
    if (doc.shortId) return { shortId: doc.shortId };

    const shortId = await uniqueDocumentShortId(ctx);
    await ctx.db.patch(documentId, { shortId });
    return { shortId };
  },
});

/** The time of a change to a document's text. Always later than the one before,
 *  so the panel can tell which of two copies is newer. */
function changedAt(doc: Doc<"documents">): number {
  return Math.max(Date.now(), doc.updatedAt + 1);
}

/**
 * Persist a manual edit the user made in the document panel. These documents
 * are durable artifacts, so the user's own edits save straight to the row
 * (debounced on the client) rather than riding along on the next message.
 *
 * `base` is the copy the edit was made to. If the document has changed since,
 * by FES AI or in another tab, the save has both changes, and the answer has
 * the text they make together. Pages from before this was added send no `base`,
 * and their text replaces what is there.
 */
export const updateDocumentContent = mutation({
  args: {
    documentId: v.id("documents"),
    content: v.string(),
    base: v.optional(v.string()),
    /** `base` the way the editor writes it, if that is different. */
    shownBase: v.optional(v.string()),
  },
  returns: v.object({
    version: v.number(),
    /** What the document says now, if that isn't `content`. */
    merged: v.union(v.string(), v.null()),
    /** The same words were changed twice, and both versions are in `merged`. */
    bothKept: v.boolean(),
  }),
  handler: async (ctx, { documentId, content, base, shownBase = base }) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new ConvexError("Not authenticated");

    const doc = await ctx.db.get(documentId);
    if (!doc || doc.userId !== identity.subject) {
      throw new Error("Document not found");
    }
    // Gone with its chat (artifactParent.ts): an orphan can't be edited.
    if (!(await liveParentThread(ctx, doc.threadId, doc.userId))) {
      throw new Error("Document not found");
    }

    const current = await readDocumentBody(ctx, doc);
    let next = { text: content, bothKept: false };
    if (base !== undefined && shownBase !== undefined && base !== current) {
      const isCode = doc.format === "code";
      const theirs = mergeText({ base, mine: shownBase, theirs: current }, { isCode, keep: "theirs" }).text;
      next = mergeText({ base: shownBase, mine: content, theirs }, { isCode });
    }

    const version = changedAt(doc);
    await setDocumentBody(ctx, doc, next.text);
    await ctx.db.patch(documentId, { status: "complete", updatedAt: version });
    return { version, merged: next.text === content ? null : next.text, bothKept: next.bothKept };
  },
});

/**
 * Open the live document row and its pending chat card in one transaction.
 * A createDocument tool call should only ever surface one document phase.
 */
export const openStreamingDocument = internalMutation({
  args: {
    threadId: v.id("threads"),
    userId: v.string(),
    assistantId: v.id("messages"),
    streamId: attemptStreamId,
    format: v.union(v.literal("markdown"), v.literal("code")),
    contentOffset: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    // Streamed straight off the model, outside any tool call: the seat is
    // re-read here, in the same transaction as the insert.
    await assertStillAllowed(ctx, args.userId);
    // A late stream after the chat was deleted or purged writes nothing.
    const parent = await requireLiveParentThread(ctx, args.threadId, args.userId);
    const assistant = await ctx.db.get(args.assistantId);
    if (!assistant || assistant.threadId !== args.threadId) {
      throw new Error("Assistant message not found");
    }
    assertOpenAttempt(assistant, args.streamId);

    // Incognito chats get no share token: nothing in them opens by link.
    const incognito = parent.incognito === true;
    const documentId = await ctx.db.insert("documents", {
      threadId: args.threadId,
      userId: args.userId,
      title: "",
      contentId: await createDocumentBody(ctx, ""),
      hasContent: false,
      format: args.format,
      status: "streaming",
      ...(incognito ? {} : { shortId: await uniqueDocumentShortId(ctx) }),
      createdByMessageId: args.assistantId,
      updatedAt: Date.now(),
    });

    await ctx.db.patch(args.assistantId, {
      phases: [
        ...(assistant.phases ?? []),
        {
          kind: "document",
          op: "create",
          documentId,
          ...(args.contentOffset !== undefined
            ? { contentOffset: args.contentOffset }
            : {}),
          pending: true,
        },
      ],
      updatedAt: Date.now(),
    });

    return { documentId };
  },
});

/**
 * Patch the partial title/content of a still-streaming document as whirl's tool
 * input arrives. Throttled by the caller; a no-op once the row is gone.
 */
export const patchStreamingContent = internalMutation({
  args: {
    documentId: v.id("documents"),
    title: v.string(),
    content: v.string(),
    fileName: v.optional(v.string()),
    language: v.optional(v.string()),
  },
  handler: async (ctx, { documentId, title, content, fileName, language }) => {
    const doc = await ctx.db.get(documentId);
    if (!doc) return;
    if (doc.status !== "streaming") return;
    if (!(await isStillAllowed(ctx, doc.userId))) return;
    if (!(await liveParentThread(ctx, doc.threadId, doc.userId))) return;

    await setDocumentBody(ctx, doc, content);

    /* Only the metadata that actually moved. Any patch here re-runs every
       query that lists this thread's artifacts, and per-flush churn is
       precisely what the body split exists to stop — the title settles after
       a few deltas and then this writes nothing at all. `updatedAt` waits for
       finalize; nothing watching a half-written document sorts by it. */
    const patch: Record<string, unknown> = {};
    if (title !== doc.title) patch.title = title;
    const name = fileName === undefined ? undefined : fileNameLine(fileName);
    if (name !== undefined && name !== doc.fileName) patch.fileName = name;
    if (language !== undefined && language !== doc.language) {
      patch.language = language;
    }
    if (Object.keys(patch).length > 0) await ctx.db.patch(documentId, patch);
  },
});

/**
 * Close out a streaming document with its final title + body once the tool call
 * completes. Also used (after openStreamingDocument) for the rare provider
 * that delivers the whole tool input in one shot with no streaming deltas.
 */
export const finalizeDocument = internalMutation({
  args: {
    documentId: v.id("documents"),
    title: v.string(),
    content: v.string(),
    format: v.union(v.literal("markdown"), v.literal("code")),
    fileName: v.optional(v.string()),
    language: v.optional(v.string()),
  },
  handler: async (
    ctx,
    { documentId, title, content, format, fileName, language },
  ) => {
    const doc = await ctx.db.get(documentId);
    if (!doc) return;
    // Chat gone (deleted, purged): a late finalize saves nothing.
    if (!(await liveParentThread(ctx, doc.threadId, doc.userId))) return;
    if (!(await isStillAllowed(ctx, doc.userId))) {
      // Access ended mid-stream: close the row as it stands, write nothing new.
      if (doc.status === "streaming") {
        await ctx.db.patch(documentId, { status: "complete", updatedAt: changedAt(doc) });
      }
      return;
    }
    await setDocumentBody(ctx, doc, content);
    await ctx.db.patch(documentId, {
      title,
      format,
      ...(fileName !== undefined ? { fileName: fileNameLine(fileName) } : {}),
      ...(language !== undefined ? { language } : {}),
      status: "complete",
      updatedAt: changedAt(doc),
    });
  },
});

/**
 * Apply whirl's targeted find/replace edits to a document. Each `find` must
 * match the current content EXACTLY and appear exactly once — no fuzzy matching,
 * because the model is handed the document's current text in its prompt, so it
 * can (and must) copy anchors verbatim. Ambiguous or missing snippets are
 * skipped and reported back, along with the document's current content, so the
 * model can re-anchor on a retry. Returns the resulting content + title, and
 * `shown`: the document as the model knows it now.
 */
export const applyDocumentEdits = internalMutation({
  args: {
    // As the model wrote it, so it may not be an id at all.
    documentId: v.string(),
    userId: v.string(),
    // The chat the turn runs in, from the turn itself, never from the model.
    // Optional only for a reply that was already running when this shipped:
    // its call names no chat, so it is refused rather than failing validation.
    threadId: v.optional(v.id("threads")),
    /** The reply making the edits, and its run. */
    assistantId: v.optional(v.id("messages")),
    streamId: attemptStreamId,
    edits: v.array(documentEditValidator),
    /** The text the model made its edits to, if it was shown all of it. */
    shown: v.optional(v.string()),
  },
  handler: async (ctx, { documentId, userId, threadId, assistantId, streamId, edits, shown }) => {
    const id = ctx.db.normalizeId("documents", documentId);
    const doc = id && (await ctx.db.get(id));
    if (
      !doc ||
      doc.userId !== userId ||
      doc.threadId !== threadId ||
      !(await liveParentThread(ctx, doc.threadId, userId))
    ) {
      return {
        ok: false as const,
        applied: 0,
        failed: [{ find: "", reason: "document not found in this chat" }],
        title: "",
        content: "",
      };
    }
    if (assistantId && !isOpenAttempt(await ctx.db.get(assistantId), streamId)) {
      return {
        ok: false as const,
        applied: 0,
        failed: [{ find: "", reason: "the reply was stopped" }],
        title: doc.title,
        content: "",
      };
    }
    if (!(await isStillAllowed(ctx, userId))) {
      return {
        ok: false as const,
        applied: 0,
        failed: [{ find: "", reason: "access ended" }],
        title: doc.title,
        content: "",
      };
    }

    const isCode = doc.format === "code";
    const change = (text: string) => applyFindReplaceEdits(text, edits, isCode ? undefined : plainDashesAfter);
    const current = await readDocumentBody(ctx, doc);
    const { ok, applied, failed, content: direct } = change(current);
    let content = direct;
    let nowShown = direct;
    /* The person has typed since. Put straight into their text, a new
       paragraph would land in the middle of a sentence they carried on. */
    if (ok && shown !== undefined && shown !== current) {
      const meant = change(shown);
      const merged = mergeText({ base: shown, mine: current, theirs: meant.content }, { isCode });
      if (meant.ok && !merged.bothKept) {
        content = merged.text;
        nowShown = meant.content;
      }
    }

    if (applied > 0) {
      await setDocumentBody(ctx, doc, content);
      await ctx.db.patch(doc._id, {
        status: "complete",
        updatedAt: changedAt(doc),
      });
    }

    return { ok, applied, failed, title: doc.title, content, shown: nowShown };
  },
});
