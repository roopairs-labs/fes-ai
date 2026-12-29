import { ConvexError, v } from "convex/values";

import { internalMutation, type MutationCtx } from "./_generated/server";
import { assertOpenAttempt, attemptStreamId, isOpenAttempt } from "./inference/replyAttempt";
import {
  applyFindReplaceEdits,
  findReplaceEditValidator,
} from "./inference/textMatch";
import { wholeText } from "./inference/wholeText";
import {
  createHtmlBody,
  readHtmlBody,
  setHtmlBody,
} from "./artifactContent";
import { artifactBindingValidator } from "./validators";
import { assertStillAllowed, isStillAllowed, query } from "./membership/guard";
import { liveParentThread, requireLiveParentThread } from "./artifactParent";
import { closedToOwner } from "./sharing/chatCompany";
import { isBeingDeleted } from "./sharing/threadAccess";

const MAX_TITLE_LENGTH = 120;

// 12 chars over a 31-symbol alphabet ≈ 59 bits — these are unauthenticated
// public tokens (the only gate on /visual/{shortId}), so the space must be far
// too large to brute-force or scrape. Keep in sync with threads' SHARE_ID_LENGTH.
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

/** A public share token not already taken (widens on the rare clash). */
async function uniqueShortId(ctx: MutationCtx): Promise<string> {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const id = randomToken(SHORT_ID_LENGTH);
    const existing = await ctx.db
      .query("htmlArtifacts")
      .withIndex("by_short_id", (q) => q.eq("shortId", id))
      .first();
    if (!existing) return id;
  }
  return randomToken(SHORT_ID_LENGTH + 3);
}

/**
 * The live row behind an inline HTML card or the full-HTML side panel.
 * Auth-scoped: a user only ever reads their own artifacts. Returns null when
 * it's gone (e.g. the thread was deleted) so the card/panel settles gracefully.
 */
export const getHtmlArtifact = query({
  args: {
    htmlId: v.id("htmlArtifacts"),
    // Sent only by clients that open a tokenless visual in the sandboxed
    // wrapper (apps/v2 lib/html-frame buildSandboxedPreviewPage).
    sandboxedPreview: v.optional(v.boolean()),
  },
  handler: async (ctx, { htmlId, sandboxedPreview }) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new ConvexError("Not authenticated");

    const row = await ctx.db.get(htmlId);
    if (!row || row.userId !== identity.subject) return null;
    // Gone with its chat (artifactParent.ts).
    const parent = await liveParentThread(ctx, row.threadId, row.userId);
    if (!parent || (await closedToOwner(ctx, parent, row.userId))) return null;
    /* Clients from before the sandboxed preview open a visual with no usable
       link as a raw page carrying the app's origin. They get no such visual
       (incognito chats, rows from before tokens): fail closed. */
    const usableLink = !parent.incognito && !!row.shortId;
    if (!sandboxedPreview && !usableLink) return null;
    // The body lives in its own row now; the card/panel still wants one object.
    // shortId null: an incognito chat's link never opens, so the card opens
    // the sandboxed preview and offers no Copy link.
    return {
      ...row,
      content: await readHtmlBody(ctx, row),
      ...(parent.incognito ? { shortId: null } : {}),
    };
  },
});

/**
 * Public read for a shared artifact by its short token — powers
 * {site}/visual/{shortId}. Deliberately UNAUTHENTICATED: the token is the gate,
 * so anyone with the link can view it. Returns only what the share page needs
 * (title/content/kind), and only for a completed artifact, so in-progress,
 * failed, or empty ones are never exposed.
 *
 * An artifact that reads live integration data is never served here. Its
 * bindings only mean anything when run as the owner, and running them for a
 * stranger — or serving a body whose whole point is the owner's data — is not
 * something a share link should be able to ask for. The page gets an explicit
 * locked answer instead of a 404 so it can say why.
 */
export const getSharedArtifact = query({
  args: { shortId: v.string() },
  handler: async (ctx, { shortId }) => {
    const row = await ctx.db
      .query("htmlArtifacts")
      .withIndex("by_short_id", (q) => q.eq("shortId", shortId))
      .first();
    if (!row || row.status !== "complete") return null;
    // Only while its chat exists and isn't incognito (artifactParent.ts).
    const parent = await liveParentThread(ctx, row.threadId, row.userId);
    if (!parent || parent.incognito || isBeingDeleted(parent)) return null;
    if ((row.bindings?.length ?? 0) > 0) {
      return { dataLocked: true as const };
    }
    const content = await readHtmlBody(ctx, row);
    if (!content) return null;
    return {
      title: row.title,
      content,
      kind: row.kind,
      runtime: row.runtime ?? ("html" as const),
    };
  },
});

const ACCESS_ENDED_ARTIFACT_ERROR = "Access to FES AI ended before this finished.";

/**
 * Open a brand-new HTML artifact (inline viz or full page) for whirl to stream
 * into. Inserted empty and "streaming" on tool-input-start, before a token of
 * the body arrives, so the card/panel can latch onto the live row and watch it
 * fill in. {@link finalizeStreamingHtml} closes it out.
 */
export const createStreamingHtml = internalMutation({
  args: {
    threadId: v.id("threads"),
    userId: v.string(),
    kind: v.union(v.literal("inline"), v.literal("full")),
    runtime: v.optional(v.union(v.literal("html"), v.literal("react"))),
    createdByMessageId: v.optional(v.id("messages")),
    streamId: attemptStreamId,
  },
  handler: async (ctx, args) => {
    // Streamed straight off the model, outside any tool call: the seat is
    // re-read here, in the same transaction as the insert.
    await assertStillAllowed(ctx, args.userId);
    // A late stream after the chat was deleted or purged writes nothing.
    const parent = await requireLiveParentThread(ctx, args.threadId, args.userId);
    if (args.createdByMessageId) {
      const message = await ctx.db.get(args.createdByMessageId);
      if (!message || message.threadId !== args.threadId) {
        throw new ConvexError("Assistant message not found");
      }
      assertOpenAttempt(message, args.streamId);
    }
    // Incognito chats get no share token: nothing in them opens by link.
    const incognito = parent.incognito === true;
    const htmlId = await ctx.db.insert("htmlArtifacts", {
      threadId: args.threadId,
      userId: args.userId,
      kind: args.kind,
      ...(args.runtime ? { runtime: args.runtime } : {}),
      title: "",
      contentId: await createHtmlBody(ctx, ""),
      hasContent: false,
      status: "streaming",
      ...(incognito ? {} : { shortId: await uniqueShortId(ctx) }),
      ...(args.createdByMessageId
        ? { createdByMessageId: args.createdByMessageId }
        : {}),
      updatedAt: Date.now(),
    });
    return { htmlId };
  },
});

/**
 * Patch the partial title/content of an artifact while the main agent is still
 * writing it. Throttled by the caller; a no-op once the row is gone, and it
 * never touches `status`. ("generating" is a legacy status from the retired
 * background page builder — tolerated so an in-flight row at deploy settles.)
 */
export const patchHtmlContent = internalMutation({
  args: {
    htmlId: v.id("htmlArtifacts"),
    content: v.string(),
    title: v.optional(v.string()),
  },
  handler: async (ctx, { htmlId, content, title }) => {
    const row = await ctx.db.get(htmlId);
    if (!row) return;
    if (row.status !== "streaming" && row.status !== "generating") return;
    if (!(await isStillAllowed(ctx, row.userId))) return;
    if (!(await liveParentThread(ctx, row.threadId, row.userId))) return;

    await setHtmlBody(ctx, row, content);

    /* Title only when it actually moved — see the note in documents.ts's
       patchStreamingContent. Every write to this row re-runs the thread's
       artifact listing, so a streaming body must not touch it. */
    if (title !== undefined && title !== row.title) {
      await ctx.db.patch(htmlId, { title });
    }
  },
});

/**
 * Close out a streaming artifact with its final body once the tool call
 * completes. Also used (after createStreamingHtml) for the rare provider
 * that delivers the whole tool input in one shot with no streaming deltas.
 */
export const finalizeStreamingHtml = internalMutation({
  args: {
    htmlId: v.id("htmlArtifacts"),
    title: v.string(),
    content: v.string(),
    // React artifacts declare their data bindings in the same tool call that
    // writes the body, so they land here rather than at row creation.
    bindings: v.optional(v.array(artifactBindingValidator)),
    // Likewise for inline-vs-panel: a react artifact's mode arrives inside the
    // tool input, so the row is opened before it's known. The stream promotes
    // the row as soon as the field closes; this is the backstop for when it
    // closes too late for that (or never streams at all).
    kind: v.optional(v.union(v.literal("inline"), v.literal("full"))),
  },
  handler: async (ctx, { htmlId, title, content, bindings, kind }) => {
    const row = await ctx.db.get(htmlId);
    if (!row) return;
    // Chat gone (deleted, purged): a late finalize saves nothing.
    if (!(await liveParentThread(ctx, row.threadId, row.userId))) return;
    if (!(await isStillAllowed(ctx, row.userId))) {
      // Access ended mid-stream: settle the row as failed, write no body.
      if (row.status !== "complete") {
        await ctx.db.patch(htmlId, {
          status: "failed",
          error: ACCESS_ENDED_ARTIFACT_ERROR,
          updatedAt: Date.now(),
        });
      }
      return;
    }
    await setHtmlBody(ctx, row, content);
    await ctx.db.patch(htmlId, {
      title: wholeText(title.slice(0, MAX_TITLE_LENGTH)),
      status: "complete",
      ...(bindings ? { bindings } : {}),
      ...(kind && kind !== row.kind ? { kind } : {}),
      updatedAt: Date.now(),
    });
  },
});

/**
 * Close out a streaming artifact that never finished — a stop, a provider
 * error, a broken tool call. Used for react artifacts, where a partial body
 * can't render at all and salvaging it would only produce a card showing a
 * syntax error. HTML artifacts keep taking the salvage path instead.
 */
export const failStreamingHtml = internalMutation({
  args: {
    htmlId: v.id("htmlArtifacts"),
    error: v.string(),
  },
  handler: async (ctx, { htmlId, error }) => {
    const row = await ctx.db.get(htmlId);
    if (!row || row.status === "complete") return;
    await ctx.db.patch(htmlId, {
      status: "failed",
      error,
      updatedAt: Date.now(),
    });
  },
});

/**
 * Apply whirl's targeted find/replace edits to an artifact (inline or full).
 * Each `find` must match the current content exactly and appear once — the model
 * is handed the artifact's current HTML in its prompt, so it copies anchors
 * verbatim. Ambiguous/missing snippets are skipped and reported back, with the
 * current content, so the model can re-anchor on a retry.
 */
export const applyHtmlEdits = internalMutation({
  args: {
    // As the model wrote it, so it may not be an id at all.
    htmlId: v.string(),
    userId: v.string(),
    // The chat the turn runs in, from the turn itself, never from the model.
    // Optional only for a reply that was already running when this shipped:
    // its call names no chat, so it is refused rather than failing validation.
    threadId: v.optional(v.id("threads")),
    /** The reply making the edits, and its run. */
    assistantId: v.optional(v.id("messages")),
    streamId: attemptStreamId,
    edits: v.array(findReplaceEditValidator),
  },
  handler: async (ctx, { htmlId, userId, threadId, assistantId, streamId, edits }) => {
    const id = ctx.db.normalizeId("htmlArtifacts", htmlId);
    const row = id && (await ctx.db.get(id));
    if (
      !row ||
      row.userId !== userId ||
      row.threadId !== threadId ||
      !(await liveParentThread(ctx, row.threadId, userId))
    ) {
      return {
        ok: false as const,
        applied: 0,
        failed: [{ find: "", reason: "artifact not found in this chat" }],
        title: "",
        content: "",
        kind: "inline" as const,
      };
    }
    if (assistantId && !isOpenAttempt(await ctx.db.get(assistantId), streamId)) {
      return {
        ok: false as const,
        applied: 0,
        failed: [{ find: "", reason: "the reply was stopped" }],
        title: row.title,
        content: "",
        kind: row.kind,
      };
    }
    if (!(await isStillAllowed(ctx, userId))) {
      return {
        ok: false as const,
        applied: 0,
        failed: [{ find: "", reason: "access ended" }],
        title: row.title,
        content: "",
        kind: row.kind,
      };
    }

    const { ok, applied, failed, content } = applyFindReplaceEdits(
      await readHtmlBody(ctx, row),
      edits,
    );

    if (applied > 0) {
      await setHtmlBody(ctx, row, content);
      await ctx.db.patch(row._id, {
        status: "complete",
        updatedAt: Date.now(),
      });
    }

    return { ok, applied, failed, title: row.title, content, kind: row.kind };
  },
});
