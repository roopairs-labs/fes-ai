import { v } from "convex/values";

import { internal } from "./_generated/api";
import { httpAction as publicHttpAction, internalAction, internalQuery } from "./_generated/server";
import { readClerkEvent } from "./membership/clerkEvents";
import { accessMode, mirroredPrimaryEmail } from "./membership/guard";
import { captureServerEvent } from "./posthog";
import { checkSvixRequest, svixKey } from "./svix";

/**
 * Clerk webhook. Mounted at `/api/clerk-webhook` in http.ts. Subscribe it to
 * user.created, user.updated and user.deleted, and to session.created once an
 * app is in FES_HOST_APPS (hostApps/sessions.ts).
 *
 * Checks the Svix signature and its 5-minute window, then hands the event to
 * membership/clerkEvents, which mirrors the person's primary email, whether it
 * is verified, and their name into `clerkUsers`, and ends the seat of a deleted
 * account.
 *
 * Any answer other than a 2xx makes Clerk send the message again and shows it
 * as failed in its dashboard. So event types we have no use for get a 200, and
 * a signed event we can't read doesn't.
 */
export const clerkWebhook = publicHttpAction(async (ctx, req) => {
  const key = svixKey(process.env.CLERK_WEBHOOK_SECRET);
  if (!key) return new Response("Webhook not configured", { status: 500 });

  const rawBody = await req.text();
  const check = await checkSvixRequest(key, req.headers, rawBody, Date.now());
  if (!check.ok) return new Response(check.reason, { status: 401 });

  const event = readClerkEvent(rawBody);
  if (event === "unreadable") return new Response("Unreadable event", { status: 400 });
  if (event === "ignored") return new Response("ignored", { status: 200 });

  const outcome = await ctx.runMutation(internal.membership.clerkEvents.apply, {
    messageId: check.messageId,
    event,
  });
  return new Response(outcome, { status: 200 });
});

/** Waits before each retry of a Resend call that may work later. */
const RESEND_RETRY_DELAYS_MS = [60_000, 10 * 60_000, 60 * 60_000];
const RESEND_TIMEOUT_MS = 15_000;

/** Internal: the address addResendContact may use: verified, the account still
 *  there, and the product still open to everyone. */
export const contactEmail = internalQuery({
  args: { subject: v.string() },
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, { subject }) =>
    accessMode() === "public" ? await mirroredPrimaryEmail(ctx, subject) : null,
});

/**
 * Adds a new account to the Resend audience, when one is configured. Queued by
 * membership/clerkEvents in the transaction that records the sign-up. Resend
 * treats an address it already has as a success, so a retry is safe.
 */
export const addResendContact = internalAction({
  args: {
    subject: v.string(),
    firstName: v.optional(v.string()),
    lastName: v.optional(v.string()),
    retry: v.optional(v.number()),
  },
  returns: v.null(),
  handler: async (ctx, { subject, firstName, lastName, retry = 0 }): Promise<null> => {
    const apiKey = process.env.RESEND_API_KEY;
    const audienceId = process.env.RESEND_AUDIENCE_ID;
    if (!apiKey || !audienceId) return null;
    const email: string | null = await ctx.runQuery(internal.clerk.contactEmail, { subject });
    if (!email) return null;

    const status = await fetch(`https://api.resend.com/audiences/${audienceId}/contacts`, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ email, first_name: firstName, last_name: lastName, unsubscribed: false }),
      signal: AbortSignal.timeout(RESEND_TIMEOUT_MS),
    }).then(
      (res) => res.status,
      () => null,
    );
    const success = status !== null && status >= 200 && status < 300;
    const mayWorkLater = status === null || status === 408 || status === 429 || status >= 500;
    const delay = RESEND_RETRY_DELAYS_MS[retry];
    // Queued before the analytics call, which could hang and lose the retry.
    if (mayWorkLater && delay !== undefined) {
      const next = { subject, firstName, lastName, retry: retry + 1 };
      await ctx.scheduler.runAfter(delay, internal.clerk.addResendContact, next);
    } else if (!success) {
      console.warn(`[clerk] couldn't add ${subject} to the Resend audience (${status ?? "no answer"})`);
    }
    await captureServerEvent({
      event: "resend_contact_synced",
      distinctId: subject,
      properties: { source: "clerk_webhook", resend_status: status, success },
    });
    return null;
  },
});
