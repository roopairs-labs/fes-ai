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

type Message = {
  id: string;
  /** How far from now the message says it was sent. */
  offsetMs?: number;
  signatures?: (valid: string) => string;
};

/** The request Svix would send for this event. A string body goes as is. */
export async function signedRequest(event: unknown, { id, offsetMs = 0, signatures }: Message): Promise<RequestInit> {
  const body = typeof event === "string" ? event : JSON.stringify(event);
  const timestamp = Math.floor((Date.now() + offsetMs) / 1000);
  const valid = await svixSignature({ id, timestamp, body });
  return {
    method: "POST",
    headers: {
      "svix-id": id,
      "svix-timestamp": String(timestamp),
      "svix-signature": signatures?.(valid) ?? `v1,${valid}`,
    },
    body,
  };
}

export const WEBHOOK_PATH = "/api/clerk-webhook";
type Backend = { fetch(path: string, init?: RequestInit): Promise<Response> };

/** Sends one delivery to the webhook route. */
export async function deliver(backend: Backend, event: unknown, message: Message): Promise<Response> {
  return await backend.fetch(WEBHOOK_PATH, await signedRequest(event, message));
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
