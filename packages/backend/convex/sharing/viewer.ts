import { v } from "convex/values";

import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import {
  httpAction as publicHttpAction,
  internalQuery,
} from "../_generated/server";
import { httpAction } from "../membership/guard";
import { decideThreadAccess, threadAudiencesEnabled } from "./threadAccess";

/* What a chat looks like to someone who is not its owner (an audience
   reader). Owners keep the full payload in messages:listForThread; readers
   get this one. It carries message text and attachment names only:
   - no phases (reasoning, tool calls, search sources, artifact internals),
   - no model, token, cost, memory or stream metadata,
   - no integration or skill mention chips (they point at the owner's installs),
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
    content: message.content,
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

/** Internal: the attachment's storage id when the caller may read its chat right now, else null. */
export const attachmentGrant = internalQuery({
  args: { messageId: v.string(), attachmentId: v.string() },
  returns: v.union(
    v.null(),
    v.object({ storageId: v.id("_storage"), name: v.string(), type: v.string() }),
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
    return { storageId: attachment.storageId as Id<"_storage">, name: attachment.name, type: attachment.type };
  },
});

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  Vary: "Origin",
} as const;

function notFound(): Response {
  return new Response("Not found", {
    status: 404,
    headers: { ...CORS, "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8" },
  });
}

/** RFC 5987 filename for Content-Disposition. */
function dispositionName(name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

/**
 * GET /sharing/attachment?messageId=...&attachmentId=... with the Clerk
 * bearer token. Re-checks access on every request (membership gate, then
 * the thread access decision) and streams the file as a download with
 * no-store, so nothing reusable is handed out.
 */
export const attachmentDownload = httpAction(async (ctx, request) => {
  // Readers only exist when audiences are on; until then the route is closed.
  if (!threadAudiencesEnabled()) return notFound();
  const url = new URL(request.url);
  const messageId = url.searchParams.get("messageId");
  const attachmentId = url.searchParams.get("attachmentId");
  if (!messageId || !attachmentId) return notFound();
  const grant = await ctx.runQuery(internal.sharing.viewer.attachmentGrant, {
    messageId,
    attachmentId,
  });
  if (!grant) return notFound();
  const blob = await ctx.storage.get(grant.storageId);
  if (!blob) return notFound();
  return new Response(blob, {
    status: 200,
    headers: {
      ...CORS,
      "Cache-Control": "no-store, private",
      "Content-Type": grant.type || "application/octet-stream",
      "Content-Disposition": dispositionName(grant.name),
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    },
  });
});

/** CORS preflight for the download; browsers send no credentials on it. */
export const attachmentDownloadOptions = publicHttpAction(async () =>
  new Response(null, { status: 204, headers: CORS }),
);
