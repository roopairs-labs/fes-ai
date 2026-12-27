import { v, type ObjectType } from "convex/values";

import type { Doc } from "../_generated/dataModel";
import { internalMutation, type MutationCtx, type QueryCtx } from "../_generated/server";
import { plainLine } from "../listingText";
import { appError, mirroredPrimaryEmail, normalizeEmail } from "./guard";

/* Binds an access request or invite to an address the person really owns.

   Clerk's JWT cannot say whether the primary address is verified, so the
   Svix-verified Clerk webhook (convex/clerk.ts) mirrors each user's primary
   email and its verification state into `clerkUsers`. confirmedEmailFor is
   the one seam enrollment goes through; it fails closed when the row is
   missing, late, deleted or different. */

export const EMAIL_NOT_CONFIRMED_MESSAGE = "We're confirming your email, try again in a moment.";

type ClerkWebhookUser = {
  primary_email_address_id?: string | null;
  email_addresses?: Array<{
    id: string;
    email_address: string;
    verification?: { status?: string | null } | null;
  }>;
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

const clerkUserFields = {
  subject: v.string(),
  primaryEmail: v.union(v.string(), v.null()),
  primaryEmailVerified: v.boolean(),
  name: v.optional(v.string()),
  deleted: v.boolean(),
  eventAt: v.number(),
  eventTimestamp: v.optional(v.number()),
};
type ClerkUserFields = ObjectType<typeof clerkUserFields>;

/** Clerk says to order events by the user's updated_at (our eventAt), which it
 *  doesn't bump on every change, and to break a tie with the event's own
 *  timestamp. Without both timestamps, a tie goes to the one that came last. */
function isOlder(event: ClerkUserFields, stored: Doc<"clerkUsers">): boolean {
  if (event.eventAt !== stored.eventAt) return event.eventAt < stored.eventAt;
  return (event.eventTimestamp ?? Infinity) < (stored.eventTimestamp ?? -Infinity);
}

/** Writes one Clerk event into the mirror. An event older than the stored one
 *  is ignored, and so is anything after a deletion. */
export async function mirrorClerkUser(ctx: MutationCtx, user: ClerkUserFields): Promise<"stored" | "stale"> {
  const existing = await ctx.db
    .query("clerkUsers")
    .withIndex("by_subject", (q) => q.eq("subject", user.subject))
    .first();
  if (existing && (existing.deleted || (!user.deleted && isOlder(user, existing)))) return "stale";
  const fields = {
    subject: user.subject,
    primaryEmail: user.primaryEmail ? normalizeEmail(user.primaryEmail) : undefined,
    primaryEmailVerified: user.primaryEmailVerified && !user.deleted,
    name: plainLine(user.name ?? "") || undefined,
    deleted: user.deleted,
    eventAt: user.eventAt,
    eventTimestamp: user.eventTimestamp,
    updatedAt: Date.now(),
  };
  if (existing) {
    // A deleted event carries no addresses; keep the old one for audit.
    await ctx.db.patch(existing._id, {
      ...fields,
      primaryEmail: user.deleted ? existing.primaryEmail : fields.primaryEmail,
      name: user.deleted ? existing.name : fields.name,
    });
  } else {
    await ctx.db.insert("clerkUsers", fields);
  }
  return "stored";
}

/** Internal: mirrorClerkUser on its own, without a webhook delivery. */
export const recordClerkUser = internalMutation({
  args: clerkUserFields,
  returns: v.union(v.literal("stored"), v.literal("stale")),
  handler: mirrorClerkUser,
});

/** Clerk can replay a message for 30 days, so an id has to outlive that. */
const WEBHOOK_EVENT_TTL_MS = 35 * 24 * 60 * 60 * 1000;

/** Internal, hourly cron: forget processed message ids after 35 days. */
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
