import { v } from "convex/values";

import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { isApprovalLine } from "../agentKit/plainWords";
import {
  httpAction as publicHttpAction,
  internalMutation,
  internalQuery,
} from "../_generated/server";
import { activeMembershipFor, signedInIdentity } from "../membership/guard";
import { decideThreadAccess, threadAudiencesEnabled } from "./threadAccess";

/* What a chat looks like to someone who is not its owner (an audience
   reader). Owners keep the full payload in messages:listForThread; readers
   get this one. It carries message text and attachment names only:
   - no phases (reasoning, tool calls, search sources, artifact internals),
   - no model, token, cost, memory or stream metadata,
   - no integration or skill mention chips (they point at the owner's installs),
   - no app or tool in the line after an approval,
   - no storage URLs, inline data or extracted text for attachments.
   A reader downloads an attachment through GET /sharing/attachment, which
   re-checks thread access on every request and streams the bytes with
   no-store; a Convex storage URL never reaches them. */

export type ViewerAttachment = {
  id: string;
  name: string;
  size: number;
  type: string;
  downloadable: boolean;
};

export type ViewerMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
  createdAt: number;
  status?: Doc<"messages">["status"];
  attachments: ViewerAttachment[];
  viewer: true;
};

export function formatMessageForViewer(message: Doc<"messages">): ViewerMessage {
  return {
    id: message._id,
    role: message.role,
    content: isApprovalLine(message) ? "Approved." : message.content,
    createdAt: message.createdAt,
    ...(message.status ? { status: message.status } : {}),
    attachments: (message.attachments ?? []).map((attachment) => ({
      id: attachment.id,
      name: attachment.name,
      size: attachment.size,
      type: attachment.type,
      downloadable: attachment.storageId !== undefined,
    })),
    viewer: true,
  };
}

/** Internal: the attachment's storage id and size when the caller may read its chat right now, else null. */
export const attachmentGrant = internalQuery({
  args: { messageId: v.string(), attachmentId: v.string() },
  returns: v.union(
    v.null(),
    v.object({
      storageId: v.id("_storage"),
      name: v.string(),
      type: v.string(),
      size: v.number(),
    }),
  ),
  handler: async (ctx, { messageId, attachmentId }) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) return null;
    const id = ctx.db.normalizeId("messages", messageId);
    if (!id) return null;
    const message = await ctx.db.get(id);
    if (!message) return null;
    const thread = await ctx.db.get(message.threadId);
    if (!thread || thread.lock) return null;
    const access = await decideThreadAccess(ctx, thread, identity.subject, "read");
    if (!access.allowed) return null;
    const attachment = (message.attachments ?? []).find((a) => a.id === attachmentId);
    if (!attachment?.storageId) return null;
    const meta = await ctx.db.system.get(attachment.storageId);
    if (!meta) return null;
    return {
      storageId: attachment.storageId as Id<"_storage">,
      name: attachment.name,
      type: attachment.type,
      size: meta.size,
    };
  },
});

/* A simple fixed-window limit per person on downloads: enough to stop a
   script from pulling a chat's files in a loop, far above what a reader
   clicking through attachments needs. Old windows are pruned as it goes. */
export const DOWNLOADS_PER_WINDOW = 60;
export const DOWNLOAD_WINDOW_MS = 60 * 1000;

function windowStartFor(now: number): number {
  return now - (now % DOWNLOAD_WINDOW_MS);
}

/** Internal, read-only: true when the caller has a download left in this window. HEAD uses it. */
export const hasDownloadSlot = internalQuery({
  args: {},
  returns: v.boolean(),
  handler: async (ctx) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) return false;
    const current = await ctx.db
      .query("sharingDownloadWindows")
      .withIndex("by_user_window", (q) =>
        q.eq("userId", identity.subject).eq("windowStart", windowStartFor(Date.now())),
      )
      .first();
    return (current?.count ?? 0) < DOWNLOADS_PER_WINDOW;
  },
});

/**
 * Internal: spends one download in this window when one is left (GET).
 * Checks the quota first; only a request that passes prunes old windows
 * (at most 20 rows) and writes the counter.
 */
export const takeDownloadSlot = internalMutation({
  args: {},
  returns: v.boolean(),
  handler: async (ctx) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) return false;
    const userId = identity.subject;
    const windowStart = windowStartFor(Date.now());
    const current = await ctx.db
      .query("sharingDownloadWindows")
      .withIndex("by_user_window", (q) => q.eq("userId", userId).eq("windowStart", windowStart))
      .first();
    if (current && current.count >= DOWNLOADS_PER_WINDOW) return false;
    const stale = await ctx.db
      .query("sharingDownloadWindows")
      .withIndex("by_user_window", (q) => q.eq("userId", userId).lt("windowStart", windowStart))
      .take(20);
    for (const row of stale) await ctx.db.delete(row._id);
    if (current) await ctx.db.patch(current._id, { count: current.count + 1 });
    else await ctx.db.insert("sharingDownloadWindows", { userId, windowStart, count: 1 });
    return true;
  },
});

/** Largest file the route will stream; the composer caps uploads at 20 MB. */
export const MAX_DOWNLOAD_BYTES = 25 * 1024 * 1024;

/* Content types served as themselves. Anything else, and anything a
   browser could run (HTML, SVG, XML, JavaScript), goes out as
   application/octet-stream. Every response is a download with nosniff. */
const SAFE_TYPES = new Set([
  "application/pdf",
  "application/json",
  "application/zip",
  "application/msword",
  "application/vnd.ms-excel",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "text/plain",
  "text/csv",
  "text/markdown",
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/heic",
  "audio/mpeg",
  "audio/mp4",
  "audio/wav",
  "audio/webm",
  "video/mp4",
]);

export function safeContentType(type: string): string {
  const base = type.split(";")[0]!.trim().toLowerCase();
  return SAFE_TYPES.has(base) ? base : "application/octet-stream";
}

/** Content-Disposition with a sanitized ASCII fallback and an RFC 5987 filename*. */
export function contentDisposition(rawName: string): string {
  // Drop any path and every control character (CR, LF included) first.
  const base = rawName.split(/[\\/]/).pop() ?? "";
  // eslint-disable-next-line no-control-regex
  const cleaned = base.replace(/[\u0000-\u001f\u007f]/g, "").trim() || "attachment";
  const ascii =
    cleaned
      .replace(/[^\x20-\x7e]/g, "_")
      .replace(/["\\;]/g, "_")
      .slice(0, 150)
      .trim() || "attachment";
  const encoded = encodeURIComponent(cleaned).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type",
  "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
  Vary: "Origin",
} as const;

function plain(status: number, text: string, extra: Record<string, string> = {}): Response {
  return new Response(text, {
    status,
    headers: {
      ...CORS,
      "Cache-Control": "no-store",
      "Content-Type": "text/plain; charset=utf-8",
      ...extra,
    },
  });
}

/** Internal, read-only: who is asking, without ever creating a seat. */
export const downloadCaller = internalQuery({
  args: {},
  returns: v.union(v.literal("signed_out"), v.literal("no_seat"), v.literal("ok")),
  handler: async (ctx) => {
    const identity = await signedInIdentity(ctx);
    if (!identity) return "signed_out";
    return (await activeMembershipFor(ctx, identity.subject)) ? "ok" : "no_seat";
  },
});

/**
 * GET (and HEAD) /sharing/attachment?messageId=...&attachmentId=... with the
 * Clerk bearer token. Built raw (membership/publicAllowlist.ts) so that,
 * unlike the guarded httpAction, nothing here can bootstrap a seat: the flag
 * is checked first (404 while off), then the caller must already hold an
 * active seat (existingSeatMutation's rule; platform admins included). Then
 * a per-person rate limit (GET spends; HEAD only checks) and the thread
 * access decision, then the file streams as a no-store download. HEAD
 * answers from metadata without loading the file.
 */
export const attachmentDownload = publicHttpAction(async (ctx, request) => {
  // Readers only exist when audiences are on; until then the route is closed.
  if (!threadAudiencesEnabled()) return plain(404, "Not found");
  const caller = await ctx.runQuery(internal.sharing.viewer.downloadCaller, {});
  if (caller === "signed_out") return plain(401, "Sign in to continue.");
  if (caller === "no_seat") return plain(403, "You don't have access to this workspace.");
  const url = new URL(request.url);
  const messageId = url.searchParams.get("messageId");
  const attachmentId = url.searchParams.get("attachmentId");
  if (!messageId || !attachmentId) return plain(404, "Not found");
  // HEAD checks the quota without spending it or writing anything.
  const isHead = request.method === "HEAD";
  const allowed = isHead
    ? await ctx.runQuery(internal.sharing.viewer.hasDownloadSlot, {})
    : await ctx.runMutation(internal.sharing.viewer.takeDownloadSlot, {});
  if (!allowed) {
    return plain(429, "Too many downloads. Try again in a minute.", {
      "Retry-After": String(Math.ceil(DOWNLOAD_WINDOW_MS / 1000)),
    });
  }
  const grant = await ctx.runQuery(internal.sharing.viewer.attachmentGrant, {
    messageId,
    attachmentId,
  });
  if (!grant) return plain(404, "Not found");
  if (grant.size > MAX_DOWNLOAD_BYTES) return plain(413, "This file is too large to download here.");
  const headers = {
    ...CORS,
    "Cache-Control": "no-store, private",
    "Content-Type": safeContentType(grant.type),
    "Content-Disposition": contentDisposition(grant.name),
    "Content-Length": String(grant.size),
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
  };
  if (isHead) return new Response(null, { status: 200, headers });
  const blob = await ctx.storage.get(grant.storageId);
  if (!blob) return plain(404, "Not found");
  return new Response(blob, { status: 200, headers });
});

/** CORS preflight for the download; browsers send no credentials on it. */
export const attachmentDownloadOptions = publicHttpAction(async () =>
  new Response(null, { status: 204, headers: CORS }),
);
