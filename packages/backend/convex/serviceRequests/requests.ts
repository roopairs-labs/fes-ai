import { paginationOptsValidator } from "convex/server";
import { ConvexError, v, type ObjectType } from "convex/values";

import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { mutation, query, requireMember } from "../membership/guard";
import { PERMISSIONS } from "../membership/permissions";
import { requireModule } from "../workspaceModules";
import {
  LIMITS,
  normalizeServiceRequest,
  requestRevision,
  serviceRequestInputFields,
  serviceRequestStatusValidator,
  statusChangeProblem,
  statusChangeVersion,
  type ServiceRequestStatus,
  MAX_STATUS_HISTORY,
  TERMINAL_STATUSES,
  STATUS_HISTORY_FULL_MESSAGE,
} from "./validators";

/* Service requests for a team workspace. Every function requires a member
   (membership/guard.ts). `create` only runs from an explicit Submit click in
   the UI and only records the request; it never contacts the company.

   `create` is bound to the form that sent it: the workspace the form opened
   in must still be the caller's workspace (a submission queued before a
   reassignment must not land in the new team), and the form's request key
   makes a retried Submit return the first row instead of adding another.
   Status changes need no workspace binding (the row carries its workspace
   and loadInWorkspace refuses any other) but are bound to the row version
   they were made against (changeStatus). */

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

type CreateArgs = ObjectType<typeof serviceRequestInputFields>;

async function record(ctx: MutationCtx, args: CreateArgs, expectedCreator?: string) {
  const member = await requireMember(ctx, { minRole: PERMISSIONS.requests.create });
  await requireModule(ctx, member, "requests");
  const { workspaceId, requestKey, threadId, ...input } = args;
  if (workspaceId !== member.workspaceId) {
    throw new ConvexError({
      code: "WORKSPACE_CHANGED",
      message: "Your workspace changed. Close this and start again.",
    });
  }
  if (expectedCreator !== undefined && expectedCreator !== member.userId) {
    throw invalid("Your account changed. Close this request and start again.");
  }
  if (!REQUEST_KEY.test(requestKey)) throw invalid("Invalid request identifier.");
  const earlier = await ctx.db
    .query("serviceRequests")
    .withIndex("by_workspace_creator_key", (q) =>
      q.eq("workspaceId", workspaceId).eq("createdBy", member.userId).eq("requestKey", requestKey),
    )
    .unique();
  const checked = normalizeServiceRequest(input);
  if (!checked.ok) throw invalid(checked.message, checked.field);
  // Only link a chat the caller owns; anything else is dropped, not stored.
  const thread = threadId ? await ctx.db.get(threadId) : null;
  const ownThread = thread && thread.userId === member.userId ? thread._id : null;
  if (expectedCreator !== undefined && threadId && !ownThread) {
    throw invalid("This chat is no longer available. Close this request and start again.");
  }
  if (earlier) {
    // Both normalized values have the same field order and omit empty optional fields.
    const saved = normalizeServiceRequest(earlier);
    if (
      !saved.ok ||
      earlier.threadId !== (ownThread ?? undefined) ||
      JSON.stringify(saved.value) !== JSON.stringify(checked.value)
    ) {
      throw new ConvexError({
        code: "REQUEST_CHANGED",
        message:
          "This request was already recorded with different details. Your changes were not saved. Check Requests before starting another job.",
      });
    }
    return earlier._id;
  }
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
}

// Keep the original contract for already-open tabs.
export const create = mutation({ args: serviceRequestInputFields, handler: (ctx, args) => record(ctx, args) });

export const createBound = mutation({
  args: { ...serviceRequestInputFields, expectedCreator: v.string() },
  handler: (ctx, { expectedCreator, ...args }) => record(ctx, args, expectedCreator),
});

/** Reopening a saved card finds its latest receipt without reserving another job.
 * The existing index sorts fixed-width job numbers in the order they were recorded. */
export const cardAttempt = query({
  args: {
    workspaceId: v.id("workspaces"),
    expectedCreator: v.string(),
    threadId: v.id("threads"),
    savedPhase: v.string(),
    source: v.union(v.literal("fes"), v.literal("locator")),
    companyId: v.string(),
  },
  handler: async (ctx, { workspaceId, expectedCreator, threadId, savedPhase, source, companyId }) => {
    const member = await requireMember(ctx, { minRole: PERMISSIONS.requests.create });
    await requireModule(ctx, member, "requests");
    if (
      member.workspaceId !== workspaceId ||
      member.userId !== expectedCreator ||
      (await ctx.db.get(threadId))?.userId !== member.userId
    )
      return null;
    if (!savedPhase || !companyId || savedPhase.length > 512 || companyId.length > 1024)
      throw invalid("Invalid service card.");
    const scope = JSON.stringify([workspaceId, member.userId, threadId, savedPhase, source, companyId]);
    const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(scope));
    const prefix =
      "svc_" + Array.from(new Uint8Array(hash, 0, 24), (byte) => byte.toString(16).padStart(2, "0")).join("") + "_";
    const latest = await ctx.db
      .query("serviceRequests")
      .withIndex("by_workspace_creator_key", (q) =>
        q
          .eq("workspaceId", workspaceId)
          .eq("createdBy", member.userId)
          .gte("requestKey", prefix + "00000000")
          .lte("requestKey", prefix + "99999999"),
      )
      .order("desc")
      .first();
    return { receipt: !!latest, key: latest?.requestKey ?? prefix + "00000001" };
  },
});

function orderedLog(ctx: QueryCtx, workspaceId: Id<"workspaces">, status?: ServiceRequestStatus) {
  const requests = ctx.db.query("serviceRequests");
  return (
    status === undefined
      ? requests.withIndex("by_workspace_updated", (q) => q.eq("workspaceId", workspaceId))
      : requests.withIndex("by_workspace_status_updated", (q) => q.eq("workspaceId", workspaceId).eq("status", status))
  ).order("desc");
}

function checkWorkspace(expected: Id<"workspaces"> | undefined, current: Id<"workspaces">) {
  if (expected !== undefined && expected !== current) throw invalid("Your workspace changed. Reopen Requests.");
}

export const listPage = query({
  args: {
    workspaceId: v.id("workspaces"),
    expectedActorUserId: v.string(),
    status: v.optional(serviceRequestStatusValidator),
    paginationOpts: paginationOptsValidator,
  },
  handler: async (ctx, { workspaceId, expectedActorUserId, status, paginationOpts }) => {
    const member = await requireMember(ctx, { minRole: PERMISSIONS.requests.view });
    await requireModule(ctx, member, "requests", expectedActorUserId);
    checkWorkspace(workspaceId, member.workspaceId);
    if (
      !Number.isSafeInteger(paginationOpts.numItems) ||
      paginationOpts.numItems < 1 ||
      paginationOpts.numItems > 100
    ) {
      throw invalid("Request between 1 and 100 service requests per page.");
    }
    const result = await orderedLog(ctx, member.workspaceId, status).paginate({
      ...paginationOpts,
      maximumRowsRead: 100,
      maximumBytesRead: 2 * 1024 * 1024,
    });
    return {
      ...result,
      page: result.page.map(({ _id, _creationTime, company, equipment, brand, status, urgency, zip, updatedAt }) => ({
        _id,
        _creationTime,
        companyName: company.name,
        equipment,
        brand,
        status,
        urgency,
        zip,
        updatedAt,
      })),
    };
  },
});

// Older tabs expect an array, not a pagination envelope.
export const list = query({
  args: { status: v.optional(serviceRequestStatusValidator) },
  handler: async (ctx, { status }) => {
    const member = await requireMember(ctx, { minRole: PERMISSIONS.requests.view });
    await requireModule(ctx, member, "requests");
    const rows = await orderedLog(ctx, member.workspaceId, status).take(LIST_LIMIT);
    return rows.map((row) => ({ ...row, mine: row.createdBy === member.userId }));
  },
});

export const get = query({
  args: {
    id: v.id("serviceRequests"),
    workspaceId: v.optional(v.id("workspaces")),
    expectedActorUserId: v.optional(v.string()),
  },
  handler: async (ctx, { id, workspaceId, expectedActorUserId }) => {
    const member = await requireMember(ctx, { minRole: PERMISSIONS.requests.view });
    await requireModule(ctx, member, "requests", expectedActorUserId);
    checkWorkspace(workspaceId, member.workspaceId);
    const row = await loadInWorkspace(ctx, id, member.workspaceId);
    if (!row) return null;
    return { ...row, mine: row.createdBy === member.userId };
  },
});

const STALE_MESSAGE =
  "Someone changed this request while you had it open. Nothing was saved. Check its latest status, then try again.";
const RELOAD_MESSAGE =
  "This page is out of date and someone has already changed this request. Nothing was saved. Reload the page, then try again.";

/** A status change applies only to the version of the row the caller acted
 *  on (`expectedRevision`, the status history length it showed). A late
 *  change never silently overrides a newer one, admin reopen included. */
async function changeStatus(
  ctx: MutationCtx,
  id: Id<"serviceRequests">,
  to: ServiceRequestStatus,
  rawNote: string | undefined,
  expectedActorUserId: string | undefined,
  expectedRevision: number | undefined,
): Promise<void> {
  const member = await requireMember(ctx);
  await requireModule(ctx, member, "requests", expectedActorUserId);
  const row = await loadInWorkspace(ctx, id, member.workspaceId);
  if (!row) throw new ConvexError({ code: "NOT_FOUND", message: "That request isn't here." });
  if (expectedRevision !== undefined && (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0)) {
    throw invalid("Invalid request version. Reload the page, then try again.");
  }
  const note = cleanNote(rawNote);
  const isCreator = row.createdBy === member.userId;
  const history = row.statusHistory;
  const version = statusChangeVersion({ history, expected: expectedRevision, to, by: member.userId, note });
  if (version === "replay") {
    // The caller's own change already landed; it must still be one they may make.
    const before = history[history.length - 2]?.status;
    if (before && !statusChangeProblem({ role: member.role, isCreator, from: before, to })) return;
  }
  if (version === "reload") throw new ConvexError({ code: "RELOAD", message: RELOAD_MESSAGE });
  if (version !== "apply") {
    throw new ConvexError({ code: "STALE", message: STALE_MESSAGE, revision: requestRevision(row) });
  }
  // At the cap an open request can still be closed once (Completed or
  // Cancelled), so it never sits open for good; nothing reopens it after.
  const closing = TERMINAL_STATUSES.includes(to) && !TERMINAL_STATUSES.includes(row.status);
  if (history.length >= MAX_STATUS_HISTORY && !closing) {
    throw new ConvexError({ code: "INVALID", message: STATUS_HISTORY_FULL_MESSAGE });
  }
  const problem = statusChangeProblem({ role: member.role, isCreator, from: row.status, to });
  if (problem) {
    const code = problem.startsWith("Only") ? "FORBIDDEN" : "INVALID";
    throw new ConvexError({ code, message: problem });
  }
  const now = Date.now();
  await ctx.db.patch(id, {
    status: to,
    statusHistory: [...history, { status: to, at: now, by: member.userId, ...(note ? { note } : {}) }],
    updatedAt: now,
  });
}

// `expectedRevision` stays optional so tabs opened before it existed get a
// reload message instead of a validator error (see statusChangeVersion).
const changeArgs = {
  id: v.id("serviceRequests"),
  note: v.optional(v.string()),
  expectedActorUserId: v.optional(v.string()),
  expectedRevision: v.optional(v.number()),
};

export const updateStatus = mutation({
  args: { ...changeArgs, status: serviceRequestStatusValidator },
  handler: async (ctx, { id, status, note, expectedActorUserId, expectedRevision }) => {
    await changeStatus(ctx, id, status, note, expectedActorUserId, expectedRevision);
  },
});

export const cancel = mutation({
  args: changeArgs,
  handler: async (ctx, { id, note, expectedActorUserId, expectedRevision }) => {
    await changeStatus(ctx, id, "cancelled", note, expectedActorUserId, expectedRevision);
  },
});
