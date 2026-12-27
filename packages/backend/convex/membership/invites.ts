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
  isPlatformAdminUserId,
  isReservedEmail,
  membershipError,
  normalizeEmail,
  profileFor,
  requireMember,
  roleAtLeast,
  signedInIdentity,
} from "./guard";
import { roleValidator } from "./validators";

/* Invites let a Service Company's owners and admins add their own people.
   The link carries a random 32-byte token; only its SHA-256 hash is
   stored, so a database read never yields a usable link. */

const INVITE_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{20,100}$/;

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
    if (role === "owner" && member.role !== "owner") {
      throw membershipError("FORBIDDEN");
    }
    const { inviteId, inviteUrl, expiresAt } = await createInviteRow(ctx, {
      workspaceId: member.workspaceId,
      email,
      role,
      invitedBy: member.userId,
    });
    return { inviteId, inviteUrl, expiresAt };
  },
});

export const list = query({
  args: {},
  handler: async (ctx) => {
    const member = await requireMember(ctx, { minRole: "admin" });
    const rows = await ctx.db
      .query("invites")
      .withIndex("by_workspace", (q) => q.eq("workspaceId", member.workspaceId))
      .order("desc")
      .take(200);
    const now = Date.now();
    return rows.map((row) => ({
      inviteId: row._id,
      email: row.email,
      role: row.role,
      status: inviteStatus(row, now),
      expiresAt: row.expiresAt,
      createdAt: row.createdAt,
    }));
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
      status: inviteStatus(invite),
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
    return { workspaceId: invite.workspaceId, role: invite.role };
  },
});
