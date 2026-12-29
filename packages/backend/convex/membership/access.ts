import { v } from "convex/values";

import type { Doc, Id } from "../_generated/dataModel";
import {
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "../_generated/server";
import { endedHostApp } from "../hostApps/sessions";
import { plainLine } from "../listingText";
import { askerIsGone, canStillJoin, reopen, workspaceFor } from "./approvals";
import { confirmedEmailFor, confirmedEmailOrNull } from "./emailVerification";
import {
  accessMode,
  activeMembershipFor,
  appError,
  isPlatformAdminUserId,
  isReservedEmail,
  membershipError,
  mirroredPrimaryEmail,
  normalizeEmail,
  PLATFORM_WORKSPACE_NAME,
  requirePlatformAdmin,
  resolveIdentity,
  signedInIdentity,
} from "./guard";
import { cleanEmail, createInviteRow, openInvitesFor } from "./invites";
import { isOpen } from "./requestInvites";
import {
  accessRequestStatusValidator,
  decisionValidator,
  placementValidator,
} from "./validators";

/* Access requests are platform level: anyone signed in with a verified
   email can ask, platform admins decide. Approval either starts a new
   workspace for the requester to own, or picks an existing one. Either way
   they get an invite and take their seat by accepting it (approvals.ts). */

const REQUESTS_PER_DAY = 3;
const DAY_MS = 24 * 60 * 60 * 1000;
export const LIMITS = { name: 200, company: 200, role: 200, note: 2000, workspaceName: 120 };

export function cleanText(
  value: string | undefined,
  field: string,
  max: number,
  required = false,
): string | undefined {
  const trimmed = plainLine(value ?? "");
  if (!trimmed) {
    if (required) throw appError("INVALID_INPUT", `Add your ${field}.`);
    return undefined;
  }
  if (trimmed.length > max) {
    throw appError("INVALID_INPUT", `Keep the ${field} under ${max} characters.`);
  }
  return trimmed;
}

/**
 * The person's newest request. An open one follows them to a new address; a
 * closed one counts only for the address it was made with.
 */
async function latestRequest(
  ctx: QueryCtx | MutationCtx,
  userId: string,
  email: string | null,
): Promise<Doc<"accessRequests"> | null> {
  if (!email) return null;
  const newest = await ctx.db
    .query("accessRequests")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .order("desc")
    .first();
  if (newest && isOpen(newest)) return newest;
  return await ctx.db
    .query("accessRequests")
    .withIndex("by_user_email", (q) => q.eq("userId", userId).eq("email", normalizeEmail(email)))
    .order("desc")
    .first();
}

/** One is for our own staff, and the other is one person's own. */
const isClosed = ({ kind }: Doc<"workspaces">) => kind === "platform" || kind === "personal";

/** The confirmed address of the account that asked, else the one it asked with. */
async function requesterEmail(
  ctx: QueryCtx | MutationCtx,
  request: Doc<"accessRequests">,
): Promise<string> {
  const current = request.userId ? await mirroredPrimaryEmail(ctx, request.userId) : null;
  return current ?? request.email;
}

/** The seat of theirs that ended last. Nothing changes a seat after it ends,
 *  so updatedAt is when it did. */
async function lastSeat(ctx: QueryCtx | MutationCtx, userId: string): Promise<Doc<"memberships"> | null> {
  const seats = await ctx.db
    .query("memberships")
    .withIndex("by_user_status", (q) => q.eq("userId", userId).eq("status", "removed"))
    .order("desc")
    .take(50);
  return seats.sort((a, b) => b.updatedAt - a.updatedAt)[0] ?? null;
}

/** The workspace their last seat was in, until they ask for access again or our staff answer them. */
async function endedSeat(
  ctx: QueryCtx | MutationCtx,
  userId: string,
): Promise<{ workspaceName: string; endedAt: number } | null> {
  const last = await lastSeat(ctx, userId);
  if (!last) return null;
  const requests = await ctx.db
    .query("accessRequests")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .order("desc")
    .take(50);
  if (requests.some((row) => (row.decidedAt ?? row.createdAt) >= last.updatedAt)) return null;
  const workspace = await ctx.db.get(last.workspaceId);
  return workspace && { workspaceName: workspace.name, endedAt: last.updatedAt };
}

/** More seats than this is no workspace that one person had to themselves. */
const MAX_SEATS_READ = 200;

/**
 * The workspace someone had to themselves as its owner when they left, if
 * nobody has been in it since. Everything in it is still there, so our staff
 * are offered it before a new one. Someone who was removed is never the last
 * to go, so nothing is offered for them.
 */
async function leftEmpty(
  ctx: QueryCtx,
  userId: string,
): Promise<{ workspaceId: Id<"workspaces">; name: string } | null> {
  const last = await lastSeat(ctx, userId);
  if (last?.role !== "owner") return null;
  const seats = await ctx.db
    .query("memberships")
    .withIndex("by_workspace", (q) => q.eq("workspaceId", last.workspaceId))
    .take(MAX_SEATS_READ + 1);
  const wasLast =
    seats.length <= MAX_SEATS_READ &&
    seats.every((seat) => seat._id === last._id || (seat.status === "removed" && seat.updatedAt < last.updatedAt));
  const workspace = wasLast ? await ctx.db.get(last.workspaceId) : null;
  if (!workspace || isClosed(workspace)) return null;
  return { workspaceId: workspace._id, name: plainLine(workspace.name) };
}

/** How the UI decides what to show. Never throws for signed-in non-members. */
export const me = query({
  args: {},
  handler: async (ctx) => {
    const mode = accessMode();
    const identity = await signedInIdentity(ctx);
    if (!identity) {
      const app = await endedHostApp(ctx);
      return {
        signedIn: false,
        ...(app ? { endedHostApp: app } : {}),
        mode,
        platformAdmin: false,
        member: null,
        endedSeat: null,
        pendingRequest: null,
        email: null,
        invites: [],
      };
    }
    const resolved = await resolveIdentity(ctx, identity);
    let member: {
      workspaceId: Id<"workspaces"> | null;
      workspaceName: string;
      role: "owner" | "admin" | "member";
      email: string;
    } | null = null;
    if (resolved.role) {
      const workspace = resolved.workspaceId
        ? await ctx.db.get(resolved.workspaceId)
        : null;
      member = {
        workspaceId: resolved.workspaceId,
        workspaceName: workspace?.name ?? PLATFORM_WORKSPACE_NAME,
        role: resolved.role,
        email: resolved.email ?? "",
      };
    }
    // Without a confirmed address: show no request rather than a guess.
    const confirmed = await confirmedEmailOrNull(ctx, identity.subject, identity.email);
    const request = member ? null : await latestRequest(ctx, identity.subject, confirmed);
    return {
      signedIn: true,
      mode,
      platformAdmin: resolved.platformAdmin,
      member,
      endedSeat: member ? null : await endedSeat(ctx, identity.subject),
      pendingRequest: request && {
        // "invite_ended": approved, but their invite no longer lets them join.
        status:
          request.status === "invited" && !(await canStillJoin(ctx, request, confirmed))
            ? ("invite_ended" as const)
            : request.status,
        createdAt: request.createdAt,
      },
      // Null until Clerk's webhook has confirmed an address.
      email: confirmed,
      // Someone with a seat can't take another, so they are offered nothing.
      invites:
        member || !confirmed
          ? []
          : await openInvitesFor(ctx, { userId: identity.subject, email: confirmed }),
    };
  },
});

const requestFields = {
  name: v.string(),
  company: v.optional(v.string()),
  role: v.optional(v.string()),
  note: v.optional(v.string()),
};

/**
 * Signed-in only. The email comes from the identity and must match the
 * verified primary address mirrored from Clerk, never from args.
 */
export const requestAccess = mutation({
  args: requestFields,
  handler: async (ctx, args) => {
    const identity = await signedInIdentity(ctx);
    if (!identity) throw membershipError("NOT_SIGNED_IN");
    const email = await confirmedEmailFor(ctx, identity.subject, identity.email);
    return await recordRequest(ctx, { ...args, userId: identity.subject, email });
  },
});

/** For someone our staff approved whose invite no longer works. They wait for
 *  an answer again, with what they told us before. */
export const askAgain = mutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const identity = await signedInIdentity(ctx);
    if (!identity) throw membershipError("NOT_SIGNED_IN");
    const email = await confirmedEmailFor(ctx, identity.subject, identity.email);
    const request = await latestRequest(ctx, identity.subject, email);
    if (request?.status === "pending") return null;
    if (request?.status !== "invited") {
      throw appError("NOT_INVITED", "You have no invite to replace. Reload the page to ask for access.");
    }
    await recordRequest(ctx, { userId: identity.subject, email, name: request.name });
    return null;
  },
});

async function recordRequest(
  ctx: MutationCtx,
  {
    userId,
    email: rawEmail,
    ...args
  }: {
    userId: string;
    email: string;
    name: string;
    company?: string;
    role?: string;
    note?: string;
  },
) {
  {
    const email = normalizeEmail(rawEmail);
    if (isPlatformAdminUserId(userId) || (await activeMembershipFor(ctx, userId))) {
      throw appError("ALREADY_A_MEMBER", "You already have access.");
    }
    const fields = {
      name: cleanText(args.name, "name", LIMITS.name, true)!,
      company: cleanText(args.company, "company", LIMITS.company),
      role: cleanText(args.role, "job title", LIMITS.role),
      note: cleanText(args.note, "note", LIMITS.note),
    };

    const latest = await latestRequest(ctx, userId, email);
    if (latest && isOpen(latest)) {
      const invited = latest.status === "invited";
      if (invited) {
        if (await canStillJoin(ctx, latest, email)) {
          throw appError("ALREADY_INVITED", "You already have an invite. Reload the page to join.");
        }
        await reopen(ctx, latest);
      }
      // A repeat updates what was given and keeps the rest. Once their invite
      // or their seat has ended, it is a new ask, so it counts from now.
      const changes = Object.fromEntries(
        Object.entries(fields).filter(([, value]) => value !== undefined),
      );
      const asked = invited || (await endedSeat(ctx, userId)) ? { createdAt: Date.now() } : {};
      await ctx.db.patch(latest._id, { ...changes, ...asked, email });
      return { requestId: latest._id, status: "pending" as const };
    }

    const now = Date.now();
    const recent = await ctx.db
      .query("accessRequests")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .order("desc")
      .take(REQUESTS_PER_DAY);
    if (recent.filter((row) => row.createdAt > now - DAY_MS).length >= REQUESTS_PER_DAY) {
      throw appError("RATE_LIMITED", "You have sent several requests today. Try again tomorrow.");
    }

    const requestId = await ctx.db.insert("accessRequests", {
      email,
      ...fields,
      userId,
      status: "pending",
      createdAt: now,
    });
    return { requestId, status: "pending" as const };
  }
}

export const listRequests = query({
  args: { status: v.optional(accessRequestStatusValidator) },
  handler: async (ctx, { status }) => {
    await requirePlatformAdmin(ctx);
    const rows = status
      ? await ctx.db
          .query("accessRequests")
          .withIndex("by_status", (q) => q.eq("status", status))
          .order("desc")
          .take(200)
      : await ctx.db.query("accessRequests").order("desc").take(200);
    // One can still be open from before a deleted account closed its requests.
    const stuck = await Promise.all(rows.map(async (row) => isOpen(row) && (await askerIsGone(ctx, row))));
    const shown = rows.filter((_, i) => !stuck[i]);
    return await Promise.all(
      shown.map(async (row) => ({
        requestId: row._id,
        email: row.status === "pending" ? await requesterEmail(ctx, row) : row.email,
        name: plainLine(row.name),
        company: row.company ?? null,
        role: row.role ?? null,
        note: row.note ?? null,
        status: row.status,
        decidedAt: row.decidedAt ?? null,
        createdAt: row.createdAt,
        leftEmpty: row.status === "pending" && row.userId ? await leftEmpty(ctx, row.userId) : null,
      })),
    );
  },
});

export const decideRequest = mutation({
  args: {
    requestId: v.id("accessRequests"),
    decision: decisionValidator,
    placement: v.optional(placementValidator),
  },
  handler: async (ctx, { requestId, decision, placement }) => {
    const admin = await requirePlatformAdmin(ctx);
    const request = await ctx.db.get(requestId);
    if (!request) throw appError("NOT_FOUND", "That request no longer exists.");
    if (request.status !== "pending") {
      throw appError("ALREADY_DECIDED", "That request was already decided.");
    }
    const now = Date.now();
    // Saved with the decision: the address our staff saw and decided on.
    const decided = {
      email: await requesterEmail(ctx, request),
      decidedBy: admin.userId,
      decidedAt: now,
    };

    if (decision === "deny") {
      await ctx.db.patch(requestId, { status: "denied", ...decided });
      return { status: "denied" as const, workspaceId: null, inviteUrl: null };
    }

    if (
      isReservedEmail(request.email) ||
      isReservedEmail(decided.email) ||
      (request.userId !== undefined && isPlatformAdminUserId(request.userId))
    ) {
      throw appError(
        "PLATFORM_ADMIN_EMAIL",
        "Platform admins are seated in the platform workspace automatically.",
      );
    }
    if (request.userId && (await activeMembershipFor(ctx, request.userId))) {
      throw appError("ALREADY_A_MEMBER", "This person already belongs to a workspace.");
    }

    // Approval can happen days after submission, so the invite goes to the
    // verified primary address the account has now.
    const email = request.userId
      ? await confirmedEmailOrNull(ctx, request.userId)
      : cleanEmail(request.email);
    if (!email) {
      throw appError(
        "EMAIL_NOT_CONFIRMED",
        (await askerIsGone(ctx, request))
          ? "They deleted their account, so there is nobody to let in."
          : "They haven't confirmed their email address yet, so they can't be invited.",
      );
    }

    const target = placement ?? {
      kind: "new_workspace" as const,
      name: request.company ?? `${request.name} workspace`,
    };
    let workspaceId: Id<"workspaces">;
    let role: "owner" | "admin" | "member";
    if (target.kind === "new_workspace") {
      const name = cleanText(target.name, "workspace name", LIMITS.workspaceName, true)!;
      workspaceId = await workspaceFor(ctx, request, { name, approvedBy: admin.userId });
      role = "owner";
    } else {
      const workspace = await ctx.db.get(target.workspaceId);
      if (!workspace) throw appError("NOT_FOUND", "That workspace no longer exists.");
      if (isClosed(workspace)) {
        throw appError("CLOSED_WORKSPACE", "Nobody can be added to that workspace. Choose another one.");
      }
      workspaceId = workspace._id;
      role = target.role;
    }

    const { inviteUrl } = await createInviteRow(ctx, {
      workspaceId,
      email,
      role,
      invitedBy: admin.userId,
      accessRequestId: requestId,
    });
    // The invite's address, which is how joining finds a request made without an account.
    await ctx.db.patch(requestId, { status: "invited", ...decided, email });
    return { status: "invited" as const, workspaceId, inviteUrl };
  },
});
