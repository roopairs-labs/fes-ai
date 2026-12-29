import { v, type Infer } from "convex/values";
import { z } from "zod";

import { internal } from "../_generated/api";
import { internalMutation, type MutationCtx } from "../_generated/server";
import { FUNNEL_EVENTS } from "../funnel";
import { noticeNew } from "../hostApps/sessions";
import { onClerkAccountDeleted } from "./accountEvents";
import { mirrorClerkUser, primaryEmailState } from "./emailVerification";
import { accessMode } from "./guard";

/* What a verified Clerk webhook delivery does (the route is convex/clerk.ts).

   Clerk delivers at least once and in any order, and an operator can replay a
   message for 30 days, or 7 for a deletion
   (https://clerk.com/docs/guides/development/webhooks/overview). So one
   transaction checks the message id, applies the event and records the id:
   either all of it happened, or Clerk sends the message again. */

const userEventValidator = v.object({
  type: v.union(v.literal("user.created"), v.literal("user.updated")),
  subject: v.string(),
  primaryEmail: v.union(v.string(), v.null()),
  primaryEmailVerified: v.boolean(),
  firstName: v.optional(v.string()),
  lastName: v.optional(v.string()),
  eventAt: v.number(),
  eventTimestamp: v.optional(v.number()),
});
const clerkEventValidator = v.union(
  userEventValidator,
  v.object({ type: v.literal("session.created"), subject: v.string(), sessionId: v.string(), eventAt: v.number() }),
  v.object({
    type: v.literal("user.deleted"),
    subject: v.string(),
    eventAt: v.number(),
    eventTimestamp: v.optional(v.number()),
  }),
);

export type ClerkEvent = Infer<typeof clerkEventValidator>;

const envelopeSchema = z.object({
  type: z.string(),
  timestamp: z.number().nullish(),
  data: z.unknown(),
});
const userSchema = z.object({
  id: z.string().min(1),
  first_name: z.string().nullish(),
  last_name: z.string().nullish(),
  primary_email_address_id: z.string().nullish(),
  email_addresses: z.array(
    z.object({
      id: z.string(),
      email_address: z.string(),
      verification: z.object({ status: z.string().nullish() }).nullish(),
    }),
  ),
  updated_at: z.number().nullish(),
});
const sessionSchema = z.object({ id: z.string().min(1), user_id: z.string().min(1), created_at: z.number() });
const deletedUserSchema = z.object({ id: z.string().min(1) });

/** The parts of a delivery we use. "ignored" is an event type we have no use
 *  for; "unreadable" is one we handle but can't make sense of. */
export function readClerkEvent(rawBody: string): ClerkEvent | "ignored" | "unreadable" {
  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return "unreadable";
  }
  const envelope = envelopeSchema.safeParse(body);
  if (!envelope.success) return "unreadable";
  const { type, timestamp, data } = envelope.data;
  const eventTimestamp = timestamp ?? undefined;

  if (type === "user.deleted") {
    const user = deletedUserSchema.safeParse(data);
    if (!user.success) return "unreadable";
    return { type, subject: user.data.id, eventAt: timestamp ?? Date.now(), eventTimestamp };
  }
  if (type === "session.created") {
    const session = sessionSchema.safeParse(data);
    if (!session.success) return "unreadable";
    const { id, user_id, created_at } = session.data;
    return { type, subject: user_id, sessionId: id, eventAt: created_at };
  }
  if (type === "user.created" || type === "user.updated") {
    const user = userSchema.safeParse(data);
    const eventAt = user.data?.updated_at ?? timestamp;
    if (!user.success || eventAt == null) return "unreadable";
    return {
      type,
      subject: user.data.id,
      ...primaryEmailState(user.data),
      firstName: user.data.first_name?.trim() || undefined,
      lastName: user.data.last_name?.trim() || undefined,
      eventAt,
      eventTimestamp,
    };
  }
  return "ignored";
}

/** Internal: applies one verified delivery, once. "stale" means the mirror
 *  already had something newer for this person and kept it. A deletion we had
 *  already recorded is stale too, but still ends a seat that was left over. */
export const apply = internalMutation({
  args: { messageId: v.string(), event: clerkEventValidator },
  returns: v.union(v.literal("applied"), v.literal("stale"), v.literal("duplicate")),
  handler: async (ctx, { messageId, event }) => {
    const seen = await ctx.db
      .query("clerkWebhookEvents")
      .withIndex("by_svix_id", (q) => q.eq("svixId", messageId))
      .first();
    if (seen) return "duplicate";
    await ctx.db.insert("clerkWebhookEvents", { svixId: messageId, receivedAt: Date.now() });

    if (event.type === "session.created") {
      await noticeNew(ctx, { sessionId: event.sessionId, userId: event.subject, createdAt: event.eventAt });
      return "applied";
    }
    const { subject, eventAt, eventTimestamp } = event;
    const outcome = await mirrorClerkUser(
      ctx,
      event.type === "user.deleted"
        ? { subject, eventAt, eventTimestamp, deleted: true, primaryEmail: null, primaryEmailVerified: false }
        : {
            subject,
            eventAt,
            eventTimestamp,
            deleted: false,
            primaryEmail: event.primaryEmail,
            primaryEmailVerified: event.primaryEmailVerified,
            name: [event.firstName, event.lastName].filter(Boolean).join(" "),
          },
    );
    if (event.type === "user.deleted") await onClerkAccountDeleted(ctx, subject);
    if (event.type === "user.created" && accessMode() === "public") await queueSignupSteps(ctx, event);
    return outcome === "stored" ? "applied" : "stale";
  },
});

/**
 * What a new account sets off. Only while the product is open to everyone, so
 * unapproved beta sign-ups are never counted or mailed. Queued in the
 * transaction that records the message id, so a repeat can't queue it again.
 *
 * The count is funnel step 2 (W-155). Clerk tells us about every new account,
 * however it was made. The sign-up panel only sees the email and password path
 * finish, since Google sends people off to an SSO round trip and back to a
 * fresh page. The panel captures this too; PostHog folds the pair together by
 * distinct id.
 */
async function queueSignupSteps(
  ctx: MutationCtx,
  { subject, firstName, lastName }: Infer<typeof userEventValidator>,
) {
  await ctx.scheduler.runAfter(0, internal.funnel.emit, {
    event: FUNNEL_EVENTS.signupCompleted,
    distinctId: subject,
    properties: { source: "clerk_webhook" },
  });
  await ctx.scheduler.runAfter(0, internal.clerk.addResendContact, { subject, firstName, lastName });
}
