import { ConvexError, v } from "convex/values";

import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { mutation, query, requireMember } from "../membership/guard";
import { requireModule } from "../workspaceModules";
import {
  LIMITS,
  normalizeServiceRequest,
  serviceRequestInputFields,
  serviceRequestStatusValidator,
  statusChangeProblem,
  type ServiceRequestStatus,
} from "./validators";

/* Service requests for a team workspace. Every function requires a member
   (membership/guard.ts). `create` only runs from an explicit Submit click in
   the UI and only records the request; it never contacts the company.

   `create` is bound to the form that sent it: the workspace the form opened
   in must still be the caller's workspace (a submission queued before a
   reassignment must not land in the new team), and the form's request key
   makes a retried Submit return the first row instead of adding another.
   Status changes need no such binding: the row carries its workspace and
   loadInWorkspace refuses any other. */

const LIST_LIMIT = 200;

function invalid(message: string, field?: string): ConvexError<{ code: string; message: string; field?: string }> {
  return new ConvexError({ code: "INVALID", message, ...(field ? { field } : {}) });
}

/** The request, if it belongs to the caller's workspace. Another workspace's
 *  request reads as missing so its existence never leaks. */
async function loadInWorkspace(
  ctx: QueryCtx | MutationCtx,
  id: Id<"serviceRequests">,
  workspaceId: Id<"workspaces">,
): Promise<Doc<"serviceRequests"> | null> {
  const row = await ctx.db.get(id);
  if (!row || row.workspaceId !== workspaceId) return null;
  return row;
}

function cleanNote(note: string | undefined): string | undefined {
  const trimmed = note?.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > LIMITS.note) throw invalid(`Note can be at most ${LIMITS.note} characters.`, "note");
  return trimmed;
}

const REQUEST_KEY = /^[a-zA-Z0-9_-]{8,72}$/;

export const create = mutation({
  args: serviceRequestInputFields,
  handler: async (ctx, args) => {
    const member = await requireMember(ctx);
    await requireModule(ctx, member, "requests");
    const { workspaceId, requestKey, threadId, ...input } = args;
    if (workspaceId !== member.workspaceId) {
      throw new ConvexError({
        code: "WORKSPACE_CHANGED",
        message: "Your workspace changed. Close this and start again.",
      });
    }
    if (!REQUEST_KEY.test(requestKey)) throw invalid("Invalid request identifier.");
    const earlier = await ctx.db
      .query("serviceRequests")
      .withIndex("by_workspace_creator_key", (q) =>
        q.eq("workspaceId", workspaceId).eq("createdBy", member.userId).eq("requestKey", requestKey),
      )
      .first();
    if (earlier) return earlier._id;
    const checked = normalizeServiceRequest(input);
    if (!checked.ok) throw invalid(checked.message, checked.field);
    // Only link a chat the caller owns; anything else is dropped, not stored.
    const thread = threadId ? await ctx.db.get(threadId) : null;
    const ownThread = thread && thread.userId === member.userId ? thread._id : null;
    const now = Date.now();
    return await ctx.db.insert("serviceRequests", {
      ...checked.value,
      workspaceId,
      createdBy: member.userId,
      requestKey,
      ...(ownThread ? { threadId: ownThread } : {}),
      status: "submitted",
      statusHistory: [{ status: "submitted", at: now, by: member.userId }],
      createdAt: now,
      updatedAt: now,
    });
  },
});

export const list = query({
  args: { status: v.optional(serviceRequestStatusValidator) },
  handler: async (ctx, { status }) => {
    const member = await requireMember(ctx);
    await requireModule(ctx, member, "requests");
    const rows = await ctx.db
      .query("serviceRequests")
      .withIndex("by_workspace_updated", (q) => q.eq("workspaceId", member.workspaceId))
      .order("desc")
      .take(LIST_LIMIT);
    const shown = status ? rows.filter((row) => row.status === status) : rows;
    return shown.map((row) => ({ ...row, mine: row.createdBy === member.userId }));
  },
});

export const get = query({
  args: { id: v.id("serviceRequests") },
  handler: async (ctx, { id }) => {
    const member = await requireMember(ctx);
    await requireModule(ctx, member, "requests");
    const row = await loadInWorkspace(ctx, id, member.workspaceId);
    if (!row) return null;
    return { ...row, mine: row.createdBy === member.userId };
  },
});

async function changeStatus(
  ctx: MutationCtx,
  id: Id<"serviceRequests">,
  to: ServiceRequestStatus,
  rawNote: string | undefined,
): Promise<void> {
  const member = await requireMember(ctx);
  await requireModule(ctx, member, "requests");
  const row = await loadInWorkspace(ctx, id, member.workspaceId);
  if (!row) throw new ConvexError({ code: "NOT_FOUND", message: "That request isn't here." });
  const problem = statusChangeProblem({
    role: member.role,
    isCreator: row.createdBy === member.userId,
    from: row.status,
    to,
  });
  if (problem) {
    const code = problem.startsWith("Only") ? "FORBIDDEN" : "INVALID";
    throw new ConvexError({ code, message: problem });
  }
  const note = cleanNote(rawNote);
  const now = Date.now();
  await ctx.db.patch(id, {
    status: to,
    statusHistory: [...row.statusHistory, { status: to, at: now, by: member.userId, ...(note ? { note } : {}) }],
    updatedAt: now,
  });
}

export const updateStatus = mutation({
  args: { id: v.id("serviceRequests"), status: serviceRequestStatusValidator, note: v.optional(v.string()) },
  handler: async (ctx, { id, status, note }) => {
    await changeStatus(ctx, id, status, note);
  },
});

export const cancel = mutation({
  args: { id: v.id("serviceRequests"), note: v.optional(v.string()) },
  handler: async (ctx, { id, note }) => {
    await changeStatus(ctx, id, "cancelled", note);
  },
});
