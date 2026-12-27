import { v } from "convex/values";

import {
  internalMutation,
  internalQuery,
  type MutationCtx,
  type QueryCtx,
} from "../_generated/server";
import { appError, mirroredPrimaryEmail, normalizeEmail } from "./guard";

/* Binds an access request or invite to an address the person really owns.

   Clerk's JWT cannot say whether the primary address is verified, so the
   Svix-verified Clerk webhook (convex/clerk.ts) mirrors each user's primary
   email and its verification state into `clerkUsers`. confirmedEmailFor is
   the one seam enrollment goes through; it fails closed when the row is
   missing, late, deleted or different. */

export const EMAIL_NOT_CONFIRMED_MESSAGE = "We're confirming your email, try again in a moment.";

export type ClerkWebhookUser = {
  id: string;
  primary_email_address_id?: string | null;
  email_addresses?: Array<{
    id: string;
    email_address: string;
    verification?: { status?: string | null } | null;
  }>;
  updated_at?: number | null;
};

/** The primary address and whether that exact address is verified. */
export function primaryEmailState(user: ClerkWebhookUser): {
  primaryEmail: string | null;
  primaryEmailVerified: boolean;
} {
  const primary = (user.email_addresses ?? []).find(
    (entry) => entry.id === user.primary_email_address_id,
  );
  if (!primary) return { primaryEmail: null, primaryEmailVerified: false };
  return {
    primaryEmail: normalizeEmail(primary.email_address),
    primaryEmailVerified: primary.verification?.status === "verified",
  };
}

/**
 * The address a person may enroll with: the verified primary email the Clerk
 * webhook mirrored for this subject. The webhook row is authoritative
 * because Clerk's plain Convex session token (aud "convex") carries no email
 * claim. When the token does carry one (the "convex" JWT template) it must
 * match the row, so a stale token or a just-changed address can't pass.
 * Null when the row is missing, deleted, unverified or different.
 */
export async function confirmedEmailOrNull(
  ctx: QueryCtx | MutationCtx,
  subject: string,
  identityEmail?: string,
): Promise<string | null> {
  const email = await mirroredPrimaryEmail(ctx, subject);
  const claimed =
    typeof identityEmail === "string" && identityEmail.trim() !== ""
      ? normalizeEmail(identityEmail)
      : null;
  return claimed !== null && claimed !== email ? null : email;
}

/** confirmedEmailOrNull, throwing EMAIL_NOT_CONFIRMED where that answers null.
 *  Never takes an email from function args. */
export async function confirmedEmailFor(
  ctx: QueryCtx | MutationCtx,
  subject: string,
  identityEmail?: string,
): Promise<string> {
  const email = await confirmedEmailOrNull(ctx, subject, identityEmail);
  if (!email) throw appError("EMAIL_NOT_CONFIRMED", EMAIL_NOT_CONFIRMED_MESSAGE);
  return email;
}

/** True when confirmedEmailFor would return exactly this address. */
export async function verifyPrimaryEmail(
  ctx: QueryCtx | MutationCtx,
  subject: string,
  email: string,
): Promise<boolean> {
  return (await mirroredPrimaryEmail(ctx, subject)) === normalizeEmail(email);
}

/** Internal: the Clerk webhook records user.created, user.updated and user.deleted. */
export const recordClerkUser = internalMutation({
  args: {
    subject: v.string(),
    primaryEmail: v.union(v.string(), v.null()),
    primaryEmailVerified: v.boolean(),
    name: v.optional(v.string()),
    deleted: v.boolean(),
    eventAt: v.number(),
  },
  returns: v.union(v.literal("stored"), v.literal("stale")),
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("clerkUsers")
      .withIndex("by_subject", (q) => q.eq("subject", args.subject))
      .first();
    if (existing && (existing.deleted || (!args.deleted && existing.eventAt > args.eventAt))) return "stale" as const;
    const fields = {
      subject: args.subject,
      primaryEmail: args.primaryEmail ? normalizeEmail(args.primaryEmail) : undefined,
      primaryEmailVerified: args.primaryEmailVerified && !args.deleted,
      name: args.name?.trim() || undefined,
      deleted: args.deleted,
      eventAt: args.eventAt,
      updatedAt: Date.now(),
    };
    if (existing) {
      // A deleted event carries no addresses; keep the old one for audit.
      await ctx.db.patch(existing._id, {
        ...fields,
        primaryEmail: args.deleted ? existing.primaryEmail : fields.primaryEmail,
        name: args.deleted ? existing.name : fields.name,
      });
    } else {
      await ctx.db.insert("clerkUsers", fields);
    }
    return "stored" as const;
  },
});

const WEBHOOK_EVENT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** Internal: true when this Svix message id was already processed. */
export const webhookEventSeen = internalQuery({
  args: { svixId: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { svixId }) =>
    (await ctx.db
      .query("clerkWebhookEvents")
      .withIndex("by_svix_id", (q) => q.eq("svixId", svixId))
      .first()) !== null,
});

/** Internal: records a processed Svix message id. */
export const markWebhookEvent = internalMutation({
  args: { svixId: v.string() },
  returns: v.null(),
  handler: async (ctx, { svixId }) => {
    const seen = await ctx.db
      .query("clerkWebhookEvents")
      .withIndex("by_svix_id", (q) => q.eq("svixId", svixId))
      .first();
    if (!seen) await ctx.db.insert("clerkWebhookEvents", { svixId, receivedAt: Date.now() });
    return null;
  },
});

/** Internal, hourly cron: forget processed message ids after 7 days. */
export const pruneWebhookEvents = internalMutation({
  args: {},
  returns: v.number(),
  handler: async (ctx) => {
    const cutoff = Date.now() - WEBHOOK_EVENT_TTL_MS;
    const old = await ctx.db
      .query("clerkWebhookEvents")
      .withIndex("by_received_at", (q) => q.lt("receivedAt", cutoff))
      .take(500);
    for (const row of old) await ctx.db.delete(row._id);
    return old.length;
  },
});
