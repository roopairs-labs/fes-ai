/* Checks that a request was signed by Svix, which delivers Clerk's webhooks
   (https://docs.svix.com/receiving/verifying-payloads/how-manual). Web Crypto
   only, so it runs in Convex's default runtime. */

/** How far off a timestamp may be. The same 5 minutes Svix's own libraries use. */
const TOLERANCE_MS = 5 * 60 * 1000;

/** The HMAC key inside a `whsec_...` signing secret, or null when the secret
 *  is missing, empty or not base64. */
export function svixKey(secret: string | undefined): Uint8Array<ArrayBuffer> | null {
  try {
    const bytes = atob((secret ?? "").replace(/^whsec_/, ""));
    return bytes ? Uint8Array.from(bytes, (char) => char.charCodeAt(0)) : null;
  } catch {
    return null;
  }
}

// Constant time, so the comparison doesn't leak how much of a guess was right.
function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let mismatch = 0;
  for (let i = 0; i < a.length; i++) mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return mismatch === 0;
}

export type SvixCheck =
  | { ok: true; messageId: string }
  | { ok: false; reason: "Invalid signature" | "Stale timestamp" };

/**
 * The signature is an HMAC-SHA256 over `${id}.${timestamp}.${rawBody}`. The
 * header lists one `v1,<base64>` entry per active secret, so there are two
 * while a secret is being rotated.
 */
export async function checkSvixRequest(
  key: Uint8Array<ArrayBuffer>,
  headers: Headers,
  rawBody: string,
  now: number,
): Promise<SvixCheck> {
  const messageId = headers.get("svix-id");
  const timestamp = headers.get("svix-timestamp");
  const signatures = headers.get("svix-signature");
  if (!messageId || !timestamp || !signatures) return { ok: false, reason: "Invalid signature" };

  const hmacKey = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign(
    "HMAC",
    hmacKey,
    new TextEncoder().encode(`${messageId}.${timestamp}.${rawBody}`),
  );
  const expected = `v1,${btoa(String.fromCharCode(...new Uint8Array(mac)))}`;
  if (!signatures.split(" ").some((entry) => timingSafeEqual(entry, expected))) {
    return { ok: false, reason: "Invalid signature" };
  }
  const fresh = Math.abs(now - Number(timestamp) * 1000) <= TOLERANCE_MS;
  return fresh ? { ok: true, messageId } : { ok: false, reason: "Stale timestamp" };
}
