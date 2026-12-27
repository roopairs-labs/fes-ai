import { v } from "convex/values";

import type { Doc, Id } from "../_generated/dataModel";
import {
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "../_generated/server";
import { confirmedEmailFor } from "./emailVerification";
import { siteUrl } from "../site";
import {
  activateSeat,
  activeMembershipFor,
  appError,
  isAccountDeleted,
  isPlatformAdminUserId,
  isReservedEmail,
  membershipError,
  normalizeEmail,
  profileFor,
  requireMember,
  roleAtLeast,
  signedInIdentity,
  type Role,
} from "./guard";
import { roleValidator } from "./validators";

/* Invites let a Service Company's owners and admins add their own people.
   The link carries a random 32-byte token; only its SHA-256 hash is
   stored, so a database read never yields a usable link. */

const INVITE_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{20,100}$/;

/** Open invites a workspace may have at once, so `list` can show them all. */
export const MAX_OPEN_INVITES = 200;

type InviteStatus = "valid" | "expired" | "used" | "revoked";

function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function newInviteToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return base64url(bytes);
}

export async function hashInviteToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return base64url(new Uint8Array(digest));
}

/** "dee@acme.test" -> "d**@acme.test". */
export function maskEmail(email: string): string {
  const [local = "", domain = ""] = email.split("@");
  const visible = local.slice(0, 1);
  return `${visible}${"*".repeat(Math.max(2, local.length - 1))}@${domain}`;
}

export function inviteStatus(invite: Doc<"invites">, now = Date.now()): InviteStatus {
  if (invite.revokedAt) return "revoked";
  if (invite.acceptedAt) return "used";
  if (invite.expiresAt <= now) return "expired";
  return "valid";
}

/** Owners may invite at any role, admins at any but owner. */
function mayInvite(sender: Role, role: Role): boolean {
  return roleAtLeast(sender, role === "owner" ? "owner" : "admin");
}

/**
 * An invite stands on its sender's right to send it, read at the time of
 * use: a platform admin, or an active seat in that workspace whose role may
 * still invite at this one.
 */
async function senderStillMay(
  ctx: { db: QueryCtx["db"] },
  invite: Doc<"invites">,
): Promise<boolean> {
  if (await isAccountDeleted(ctx, invite.invitedBy)) return false;
  if (isPlatformAdminUserId(invite.invitedBy)) return true;
  const seat = await activeMembershipFor(ctx as QueryCtx, invite.invitedBy);
  return seat?.workspaceId === invite.workspaceId && mayInvite(seat.role, invite.role);
}

/** inviteStatus, with an invite whose sender may no longer send it shown as withdrawn. */
async function currentStatus(
  ctx: { db: QueryCtx["db"] },
  invite: Doc<"invites">,
  now = Date.now(),
): Promise<InviteStatus> {
  const status = inviteStatus(invite, now);
  return status === "valid" && !(await senderStillMay(ctx, invite)) ? "revoked" : status;
}

/** Not used, withdrawn or expired, newest first. */
async function openInvites(
  ctx: { db: QueryCtx["db"] },
  workspaceId: Id<"workspaces">,
  now: number,
): Promise<Doc<"invites">[]> {
  return await ctx.db
    .query("invites")
    .withIndex("by_workspaceId_and_acceptedAt_and_revokedAt_and_expiresAt", (q) =>
      q
        .eq("workspaceId", workspaceId)
        .eq("acceptedAt", undefined)
        .eq("revokedAt", undefined)
        .gt("expiresAt", now),
    )
    .order("desc")
    .take(MAX_OPEN_INVITES);
}

/** Refuses a new invite past the limit. Invites whose sender may no longer
 *  send them seat nobody, so at the limit those are withdrawn to make room. */
async function requireRoom(
  ctx: MutationCtx,
  workspaceId: Id<"workspaces">,
  now: number,
): Promise<void> {
  const open = await openInvites(ctx, workspaceId, now);
  if (open.length < MAX_OPEN_INVITES) return;
  let madeRoom = false;
  for (const invite of open) {
    if (await senderStillMay(ctx, invite)) continue;
    await ctx.db.patch(invite._id, { revokedAt: now });
    madeRoom = true;
  }
  if (!madeRoom) {
    throw appError(
      "TOO_MANY_INVITES",
      `This workspace already has ${MAX_OPEN_INVITES} open invites. Revoke some you no longer need, then try again.`,
    );
  }
}

function cleanEmail(raw: string): string {
  const email = normalizeEmail(raw);
  if (email.length > 254 || !EMAIL_PATTERN.test(email)) {
    throw appError("INVALID_INPUT", "Enter a valid email address.");
  }
  if (isReservedEmail(email)) {
    throw appError(
      "PLATFORM_ADMIN_EMAIL",
      "Platform admins are seated in the platform workspace automatically.",
    );
  }
  return email;
}

/** Shared with access:decideRequest. Callers check permissions first. */
export async function createInviteRow(
  ctx: MutationCtx,
  input: {
    workspaceId: Id<"workspaces">;
    email: string;
    role: "owner" | "admin" | "member";
    invitedBy: string;
  },
): Promise<{ inviteId: Id<"invites">; inviteUrl: string; expiresAt: number }> {
  const email = cleanEmail(input.email);
  const token = newInviteToken();
  const now = Date.now();
  await requireRoom(ctx, input.workspaceId, now);
  const expiresAt = now + INVITE_TTL_MS;
  const inviteId = await ctx.db.insert("invites", {
    workspaceId: input.workspaceId,
    email,
    role: input.role,
    tokenHash: await hashInviteToken(token),
    invitedBy: input.invitedBy,
    expiresAt,
    createdAt: now,
  });
  return { inviteId, inviteUrl: `${siteUrl()}/invite/${token}`, expiresAt };
}

/**
 * Someone just joined with this address, so its other open invites have done
 * their job. Left open, they would seat whoever gets the address next.
 */
export async function withdrawSpareInvites(
  ctx: MutationCtx,
  workspaceId: Id<"workspaces">,
  email: string,
  now: number,
): Promise<void> {
  const spare = ctx.db
    .query("invites")
    .withIndex("by_open_grant", (q) =>
      q
        .eq("workspaceId", workspaceId)
        .eq("email", email)
        .eq("acceptedAt", undefined)
        .eq("revokedAt", undefined)
        .gt("expiresAt", now),
    );
  for await (const invite of spare) await ctx.db.patch(invite._id, { revokedAt: now });
}

async function findByToken(
  ctx: { db: QueryCtx["db"] },
  token: string,
): Promise<Doc<"invites"> | null> {
  if (!TOKEN_PATTERN.test(token)) return null;
  const tokenHash = await hashInviteToken(token);
  return await ctx.db
    .query("invites")
    .withIndex("by_token_hash", (q) => q.eq("tokenHash", tokenHash))
    .first();
}

export const create = mutation({
  args: { email: v.string(), role: roleValidator },
  handler: async (ctx, { email, role }) => {
    const member = await requireMember(ctx, { minRole: "admin" });
    if (!mayInvite(member.role, role)) throw membershipError("FORBIDDEN");
    const { inviteId, inviteUrl, expiresAt } = await createInviteRow(ctx, {
      workspaceId: member.workspaceId,
      email,
      role,
      invitedBy: member.userId,
    });
    return { inviteId, inviteUrl, expiresAt };
  },
});

/** Every open invite, however many used or withdrawn ones came after it. */
export const list = query({
  args: {},
  handler: async (ctx) => {
    const member = await requireMember(ctx, { minRole: "admin" });
    const now = Date.now();
    const rows = await openInvites(ctx, member.workspaceId, now);
    return await Promise.all(
      rows.map(async (row) => ({
        inviteId: row._id,
        email: row.email,
        role: row.role,
        status: await currentStatus(ctx, row, now),
        expiresAt: row.expiresAt,
        createdAt: row.createdAt,
      })),
    );
  },
});

export const revoke = mutation({
  args: { inviteId: v.id("invites") },
  handler: async (ctx, { inviteId }) => {
    const member = await requireMember(ctx, { minRole: "admin" });
    const invite = await ctx.db.get(inviteId);
    if (!invite || invite.workspaceId !== member.workspaceId) {
      throw appError("NOT_FOUND", "That invite no longer exists.");
    }
    if (invite.role === "owner" && member.role !== "owner") {
      throw membershipError("FORBIDDEN");
    }
    if (!invite.acceptedAt && !invite.revokedAt) {
      await ctx.db.patch(inviteId, { revokedAt: Date.now() });
    }
    return null;
  },
});

/** Shown on /invite/[token] before sign-in. No auth by design. */
export const preview = query({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    const invite = await findByToken(ctx, token);
    if (!invite) return null;
    const workspace = await ctx.db.get(invite.workspaceId);
    return {
      workspaceName: workspace?.name ?? "",
      email: maskEmail(invite.email),
      role: invite.role,
      status: await currentStatus(ctx, invite),
    };
  },
});

/**
 * Signed-in invitee joins the workspace. The identity's email must be the
 * verified primary address mirrored from Clerk and must match the invite.
 * One-time. Repeating it answers with the seat it granted while the person
 * still holds it; once that seat has ended the link is used up for them too.
 */
export const accept = mutation({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    const identity = await signedInIdentity(ctx);
    if (!identity) throw membershipError("NOT_SIGNED_IN");
    const userId = identity.subject;
    const { name } = await profileFor(ctx, identity);
    const invite = await findByToken(ctx, token);
    if (!invite) throw appError("INVITE_INVALID", "This invite link is not valid.");

    if (invite.acceptedAt) {
      const seat = invite.acceptedBy === userId ? await activeMembershipFor(ctx, userId) : null;
      if (seat?.workspaceId === invite.workspaceId) {
        return { workspaceId: seat.workspaceId, role: seat.role };
      }
      throw appError("INVITE_USED", "This invite was already used.");
    }
    if (invite.revokedAt) throw appError("INVITE_REVOKED", "This invite was withdrawn.");
    if (invite.expiresAt <= Date.now()) {
      throw appError("INVITE_EXPIRED", "This invite has expired. Ask for a new one.");
    }
    if (!(await senderStillMay(ctx, invite))) {
      throw appError("INVITE_REVOKED", "This invite was withdrawn.");
    }
    const email = await confirmedEmailFor(ctx, userId, identity.email);
    if (email !== normalizeEmail(invite.email)) {
      throw appError(
        "INVITE_EMAIL_MISMATCH",
        "This invite is for a different email address. Sign in with the invited address.",
      );
    }
    if (isReservedEmail(email) || isPlatformAdminUserId(userId)) {
      throw appError(
        "PLATFORM_ADMIN_EMAIL",
        "Platform admins are seated in the platform workspace automatically.",
      );
    }
    const now = Date.now();
    const seat = await activateSeat(ctx, {
      workspaceId: invite.workspaceId,
      userId,
      email,
      name,
      role: invite.role,
    });
    // Already in this workspace: keep the higher role.
    if (!roleAtLeast(seat.role, invite.role)) {
      await ctx.db.patch(seat._id, { role: invite.role, updatedAt: now });
    }
    await ctx.db.patch(invite._id, { acceptedAt: now, acceptedBy: userId });
    await withdrawSpareInvites(ctx, invite.workspaceId, email, now);
    return { workspaceId: invite.workspaceId, role: invite.role };
  },
});
