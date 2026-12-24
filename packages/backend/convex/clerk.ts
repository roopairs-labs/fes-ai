import { internal } from "./_generated/api";
import { httpAction as publicHttpAction } from "./_generated/server";
import { FUNNEL_EVENTS } from "./funnel";
import { primaryEmailState, type ClerkWebhookUser } from "./membership/emailVerification";
import { accessMode } from "./membership/guard";
import { captureServerEvent } from "./posthog";

// Constant-time comparison so signature checks don't leak via timing.
function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let mismatch = 0;
  for (let i = 0; i < a.length; i++) {
    mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return mismatch === 0;
}

function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(b64);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/**
 * Verifies a Clerk webhook, which is signed with Svix. The signing secret
 * (`whsec_…`) keys an HMAC-SHA256 over `${id}.${timestamp}.${rawBody}`; the
 * resulting base64 digest must match one of the space-separated `v1,<sig>`
 * entries in the `svix-signature` header. Runs on Web Crypto so it stays in
 * Convex's default runtime (no Node).
 */
async function verifySvixSignature(
  rawBody: string,
  headers: Headers,
  secret: string,
): Promise<boolean> {
  const id = headers.get("svix-id");
  const timestamp = headers.get("svix-timestamp");
  const signatureHeader = headers.get("svix-signature");
  if (!id || !timestamp || !signatureHeader) return false;

  // Secrets are prefixed `whsec_`; the bytes after it are base64-encoded.
  const secretBytes = base64ToBytes(secret.replace(/^whsec_/, ""));
  const key = await crypto.subtle.importKey(
    "raw",
    secretBytes,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`${id}.${timestamp}.${rawBody}`),
  );
  const expected = bytesToBase64(new Uint8Array(mac));

  // Header looks like "v1,<sig> v2,<sig> …" — any matching v1 entry passes.
  return signatureHeader
    .split(" ")
    .map((entry) => entry.split(",")[1])
    .some((sig) => sig && timingSafeEqual(sig, expected));
}

/** Svix rejects deliveries whose timestamp is more than 5 minutes off. */
const SVIX_TOLERANCE_MS = 5 * 60 * 1000;

export function svixTimestampFresh(header: string | null, now: number): boolean {
  const seconds = Number(header);
  if (!header || !Number.isFinite(seconds)) return false;
  return Math.abs(now - seconds * 1000) <= SVIX_TOLERANCE_MS;
}

type ClerkUserEvent = {
  type: string;
  timestamp?: number;
  data: ClerkWebhookUser & {
    first_name?: string | null;
    last_name?: string | null;
    deleted?: boolean;
  };
};

const USER_EVENTS = new Set(["user.created", "user.updated", "user.deleted"]);

function primaryEmail(data: ClerkUserEvent["data"]): string | null {
  const emails = data.email_addresses ?? [];
  if (emails.length === 0) return null;
  const primary = emails.find((e) => e.id === data.primary_email_address_id);
  return (primary ?? emails[0]).email_address;
}

/**
 * Creates (or upserts) a contact in a Resend audience. Resend treats a POST for
 * an already-existing email as a success, so this is safe to call on repeated
 * `user.created` deliveries.
 */
async function createResendContact(input: {
  apiKey: string;
  audienceId: string;
  email: string;
  firstName?: string | null;
  lastName?: string | null;
}): Promise<{ ok: boolean; status: number }> {
  const res = await fetch(
    `https://api.resend.com/audiences/${input.audienceId}/contacts`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${input.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        email: input.email,
        first_name: input.firstName ?? undefined,
        last_name: input.lastName ?? undefined,
        unsubscribed: false,
      }),
    },
  );
  return { ok: res.ok, status: res.status };
}

/**
 * Clerk webhook. Mounted at `/api/clerk-webhook` in http.ts.
 * - user.created / user.updated / user.deleted: mirrors the primary email and
 *   its verification state into `clerkUsers` (membership/emailVerification),
 *   ignoring events older than the stored one.
 * - user.created: adds the user to the Resend audience, only when the
 *   product is open (FES_ACCESS_MODE "public"), so unapproved beta
 *   sign-ups are never mailed.
 * Signed with Svix: signature and a 5-minute timestamp window are checked,
 * and each svix-id is processed once. Returns 200 for events we
 * intentionally ignore so Clerk doesn't retry them.
 */
export const clerkWebhook = publicHttpAction(async (ctx, req) => {
  const secret = process.env.CLERK_WEBHOOK_SECRET;
  if (!secret) {
    return new Response("Webhook not configured", { status: 500 });
  }

  const raw = await req.text();
  const valid = await verifySvixSignature(raw, req.headers, secret);
  if (!valid) {
    return new Response("Invalid signature", { status: 401 });
  }
  if (!svixTimestampFresh(req.headers.get("svix-timestamp"), Date.now())) {
    return new Response("Stale timestamp", { status: 401 });
  }
  const svixId = req.headers.get("svix-id")!;
  if (await ctx.runQuery(internal.membership.emailVerification.webhookEventSeen, { svixId })) {
    return new Response("duplicate", { status: 200 });
  }

  let event: ClerkUserEvent;
  try {
    event = JSON.parse(raw);
  } catch {
    return new Response("Invalid JSON", { status: 400 });
  }

  if (USER_EVENTS.has(event.type) && typeof event.data?.id === "string") {
    const deleted = event.type === "user.deleted" || event.data.deleted === true;
    const state = deleted
      ? { primaryEmail: null, primaryEmailVerified: false }
      : primaryEmailState(event.data);
    const eventAt =
      (typeof event.data.updated_at === "number" ? event.data.updated_at : null) ??
      (typeof event.timestamp === "number" ? event.timestamp : null) ??
      Number(req.headers.get("svix-timestamp")) * 1000;
    const name = [event.data.first_name, event.data.last_name]
      .filter((part) => typeof part === "string" && part.trim() !== "")
      .join(" ");
    await ctx.runMutation(internal.membership.emailVerification.recordClerkUser, {
      subject: event.data.id,
      ...state,
      ...(name ? { name } : {}),
      deleted,
      eventAt,
    });
  }

  // Only new sign-ups go on to the Resend audience, and only while the
  // product is open; ack everything else without acting on it.
  if (event.type !== "user.created" || accessMode() !== "public") {
    await ctx.runMutation(internal.membership.emailVerification.markWebhookEvent, { svixId });
    return new Response("ok", { status: 200 });
  }
  const resendApiKey = process.env.RESEND_API_KEY;
  const audienceId = process.env.RESEND_AUDIENCE_ID;
  if (!resendApiKey || !audienceId) {
    return new Response("Webhook not configured", { status: 500 });
  }

  // Funnel step 2 (W-155). Clerk tells us about every new account, however it
  // was made — the sign-up panel only sees the email/password path finish, since
  // Google sends people off to an SSO round trip and back to a fresh page. The
  // panel captures this too; PostHog folds the pair together by distinct id.
  await captureServerEvent({
    event: FUNNEL_EVENTS.signupCompleted,
    distinctId: event.data.id,
    properties: { source: "clerk_webhook" },
  });

  const email = primaryEmail(event.data);
  if (!email) {
    await ctx.runMutation(internal.membership.emailVerification.markWebhookEvent, { svixId });
    return new Response("No email on user", { status: 200 });
  }

  const result = await createResendContact({
    apiKey: resendApiKey,
    audienceId,
    email,
    firstName: event.data.first_name,
    lastName: event.data.last_name,
  });

  await captureServerEvent({
    event: "resend_contact_synced",
    distinctId: event.data.id,
    properties: {
      source: "clerk_webhook",
      resend_status: result.status,
      success: result.ok,
    },
  });

  if (!result.ok) {
    return new Response("Failed to create Resend contact", { status: 502 });
  }
  await ctx.runMutation(internal.membership.emailVerification.markWebhookEvent, { svixId });
  return new Response("ok", { status: 200 });
});
