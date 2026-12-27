import { v } from "convex/values";

import type { Doc, Id } from "../_generated/dataModel";
import {
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "../_generated/server";
import { plainLine } from "../listingText";
import { confirmedEmailFor, confirmedEmailOrNull } from "./emailVerification";
import {
  accessMode,
  activateSeat,
  activeMembershipFor,
  appError,
  isPlatformAdminUserId,
  isReservedEmail,
  membershipError,
  mirroredName,
  mirroredPrimaryEmail,
  normalizeEmail,
  PLATFORM_WORKSPACE_NAME,
  requirePlatformAdmin,
  resolveIdentity,
  signedInIdentity,
} from "./guard";
import { createInviteRow, openInvitesFor, withdrawSpareInvites } from "./invites";
import {
  accessRequestStatusValidator,
  decisionValidator,
  placementValidator,
} from "./validators";

/* Access requests are platform level: anyone signed in with a verified
   email can ask, platform admins decide. Approval either starts a new
   Service Company workspace with the requester as owner, or seats them in
   an existing one. */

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
 * The person's newest request. A waiting one follows them to a new address; a
 * decided one counts only for the address it was made with.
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
  if (newest?.status === "pending") return newest;
  return await ctx.db
    .query("accessRequests")
    .withIndex("by_user_email", (q) => q.eq("userId", userId).eq("email", normalizeEmail(email)))
    .order("desc")
    .first();
}

/** The confirmed address of the account that asked, else the one it asked with. */
async function requesterEmail(
  ctx: QueryCtx | MutationCtx,
  request: Doc<"accessRequests">,
): Promise<string> {
  const current = request.userId ? await mirroredPrimaryEmail(ctx, request.userId) : null;
  return current ?? request.email;
}

/** The seat of theirs that ended last, until they ask for access again or our staff answer them. */
async function endedSeat(
  ctx: QueryCtx | MutationCtx,
  userId: string,
): Promise<{ workspaceName: string; endedAt: number } | null> {
  const seats = await ctx.db
    .query("memberships")
    .withIndex("by_user_status", (q) => q.eq("userId", userId).eq("status", "removed"))
    .order("desc")
    .take(50);
  // Nothing changes a seat after it ends, so updatedAt is when it did.
  const [last] = seats.sort((a, b) => b.updatedAt - a.updatedAt);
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

/** How the UI decides what to show. Never throws for signed-in non-members. */
export const me = query({
  args: {},
  handler: async (ctx) => {
    const mode = accessMode();
    const identity = await signedInIdentity(ctx);
    if (!identity) {
      return {
        signedIn: false,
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
      pendingRequest: request
        ? { status: request.status, createdAt: request.createdAt }
        : null,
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

    const pending = await latestRequest(ctx, userId, email);
    if (pending?.status === "pending") {
      // A repeat updates what was given and keeps the rest. Once a seat has
      // ended since, it is a new ask, so it counts from now.
      const changes = Object.fromEntries(
        Object.entries(fields).filter(([, value]) => value !== undefined),
      );
      const asked = (await endedSeat(ctx, userId)) ? { createdAt: Date.now() } : {};
      await ctx.db.patch(pending._id, { ...changes, ...asked, email });
      return { requestId: pending._id, status: "pending" as const };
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
    return await Promise.all(
      rows.map(async (row) => ({
        requestId: row._id,
        email: row.status === "pending" ? await requesterEmail(ctx, row) : row.email,
        name: plainLine(row.name),
        company: row.company ?? null,
        role: row.role ?? null,
        note: row.note ?? null,
        status: row.status,
        decidedAt: row.decidedAt ?? null,
        createdAt: row.createdAt,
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

    // Approval can happen days after submission. Bind the seat to the
    // account's verified primary address as it is now, in this same transaction.
    const email = request.userId ? await confirmedEmailFor(ctx, request.userId) : request.email;

    const target = placement ?? {
      kind: "new_workspace" as const,
      name: request.company ?? `${request.name} workspace`,
    };
    let workspaceId: Id<"workspaces">;
    let role: "owner" | "admin" | "member";
    if (target.kind === "new_workspace") {
      const name = cleanText(target.name, "workspace name", LIMITS.workspaceName, true)!;
      workspaceId = await ctx.db.insert("workspaces", {
        name,
        ownerUserId: request.userId ?? admin.userId,
        createdAt: now,
        kind: "company",
      });
      role = "owner";
    } else {
      const workspace = await ctx.db.get(target.workspaceId);
      if (!workspace) throw appError("NOT_FOUND", "That workspace no longer exists.");
      workspaceId = workspace._id;
      role = target.role;
    }

    let inviteUrl: string | null = null;
    if (request.userId) {
      await activateSeat(ctx, {
        workspaceId,
        userId: request.userId,
        email,
        // The Clerk profile name, else what they typed on the request.
        name: (await mirroredName(ctx, request.userId)) ?? request.name,
        role,
        by: admin.userId,
      });
      await withdrawSpareInvites(ctx, workspaceId, email, now);
    } else {
      ({ inviteUrl } = await createInviteRow(ctx, {
        workspaceId,
        email,
        role,
        invitedBy: admin.userId,
      }));
    }
    await ctx.db.patch(requestId, { status: "approved", ...decided });
    return { status: "approved" as const, workspaceId, inviteUrl };
  },
});
