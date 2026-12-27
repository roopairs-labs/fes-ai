/* Signed Clerk deliveries for tests. The secret is made up on every run, so
   nothing here can sign for a real endpoint. */

const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));

export const WEBHOOK_SECRET = `whsec_${toBase64(crypto.getRandomValues(new Uint8Array(32)))}`;

/** The base64 signature Svix would send for this message. */
export async function svixSignature(
  message: { id: string; timestamp: number; body: string },
  secret = WEBHOOK_SECRET,
): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    Uint8Array.from(atob(secret.replace("whsec_", "")), (char) => char.charCodeAt(0)),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signed = new TextEncoder().encode(`${message.id}.${message.timestamp}.${message.body}`);
  return toBase64(new Uint8Array(await crypto.subtle.sign("HMAC", key, signed)));
}

type Backend = { fetch(path: string, init?: RequestInit): Promise<Response> };

/** Sends one delivery to the webhook route. A string body goes as is. */
export async function deliver(
  backend: Backend,
  event: unknown,
  opts: { id: string; signatures?: (valid: string) => string },
): Promise<Response> {
  const body = typeof event === "string" ? event : JSON.stringify(event);
  const timestamp = Math.floor(Date.now() / 1000);
  const valid = await svixSignature({ id: opts.id, timestamp, body });
  return await backend.fetch("/api/clerk-webhook", {
    method: "POST",
    headers: {
      "svix-id": opts.id,
      "svix-timestamp": String(timestamp),
      "svix-signature": opts.signatures?.(valid) ?? `v1,${valid}`,
    },
    body,
  });
}

/** A user.created or user.updated payload, trimmed to the fields Clerk always sends. */
export function userEvent(
  type: "user.created" | "user.updated",
  user: {
    id: string;
    email: string;
    updatedAt: number;
    /** When Clerk made the event, if not at updatedAt. */
    sentAt?: number;
    verified?: boolean;
    firstName?: string | null;
    lastName?: string | null;
  },
) {
  return {
    object: "event",
    type,
    timestamp: user.sentAt ?? user.updatedAt,
    data: {
      object: "user",
      id: user.id,
      first_name: user.firstName === undefined ? "Pat" : user.firstName,
      last_name: user.lastName === undefined ? "Lee" : user.lastName,
      primary_email_address_id: "idn_primary",
      email_addresses: [
        {
          object: "email_address",
          id: "idn_primary",
          email_address: user.email,
          verification: { status: user.verified === false ? "unverified" : "verified", strategy: "email_code" },
        },
      ],
      updated_at: user.updatedAt,
    },
  };
}

export function userDeleted(id: string, timestamp: number) {
  return { object: "event", type: "user.deleted", timestamp, data: { object: "user", id, deleted: true } };
}
