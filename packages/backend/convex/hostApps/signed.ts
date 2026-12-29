import type { HostApp } from "./config";

/* Reads what a host app signed for us: a JWT, either a sign-in pass (pass.ts) or
   a notice (notice.ts). Nothing here touches the database, so one that doesn't
   hold up says nothing about who has an account. */

const MAX_LENGTH = 4_096;
const MAX_NAME_LENGTH = 256;
const ID = /^[\w-]{16,128}$/;

export type SignedProblem =
  | "malformed"
  | "unknown issuer"
  | "wrong signature"
  | "wrong origin"
  | "wrong audience"
  | "not yet valid"
  | "expired"
  | "valid for too long";

/** `issuer` only once the signature has shown that it's really them. */
export type Refusal = { ok: false; why: SignedProblem; issuer?: string };

export type Signed = {
  ok: true;
  app: HostApp;
  claims: Record<string, unknown>;
  id: string;
  issuedAt: number;
  expiresAt: number;
};

export type Expected = {
  /** Keeps a token the app signed for something else from working here. */
  type: string;
  maxSeconds: number;
  apps: HostApp[];
  /** The site the browser says it came from, for what a browser brings. */
  origin?: string;
  /** This FES AI's own address. */
  audience: string;
  now: number;
};

export async function readSigned(
  token: string,
  { type, maxSeconds, apps, origin, audience, now }: Expected,
): Promise<Signed | Refusal> {
  const parts = token.length <= MAX_LENGTH ? token.split(".") : [];
  const [header, claims] = parts.slice(0, 2).map(readObject);
  const signature = parts.length === 3 ? decode(parts[2]!) : null;
  if (!header || !claims || !signature) return { ok: false, why: "malformed" };
  if (header.alg !== "ES256" || header.typ !== type || "crit" in header) return { ok: false, why: "malformed" };

  const app = apps.find(({ issuer }) => issuer === claims.iss);
  if (!app) return { ok: false, why: "unknown issuer" };
  const signed = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
  if (!(await isSignedBy(app, signature, signed))) return { ok: false, why: "wrong signature" };

  const refuse = (why: SignedProblem): Refusal => ({ ok: false, why, issuer: app.issuer });
  if (origin !== undefined && origin !== app.origin) return refuse("wrong origin");
  if (claims.aud !== audience) return refuse("wrong audience");

  const { iat, exp, nbf = iat, jti } = claims;
  if (!isTime(iat) || !isTime(exp) || !isTime(nbf)) return refuse("malformed");
  if (typeof jti !== "string" || !ID.test(jti)) return refuse("malformed");
  if (exp - iat > maxSeconds) return refuse("valid for too long");
  if (Math.max(iat, nbf) * 1000 > now) return refuse("not yet valid");
  if (exp * 1000 <= now) return refuse("expired");
  return { ok: true, app, claims, id: jti, issuedAt: iat * 1000, expiresAt: exp * 1000 };
}

/** An id the host app uses for a person or a company. */
export const isName = (value: unknown): value is string =>
  typeof value === "string" && value !== "" && value.length <= MAX_NAME_LENGTH;

const isTime = (value: unknown): value is number => Number.isSafeInteger(value);

async function isSignedBy(
  { publicKeys }: HostApp,
  signature: Uint8Array<ArrayBuffer>,
  signed: Uint8Array<ArrayBuffer>,
): Promise<boolean> {
  for (const { kty, crv, x, y } of publicKeys) {
    try {
      const curve = { name: "ECDSA", namedCurve: "P-256" };
      const key = await crypto.subtle.importKey("jwk", { kty, crv, x, y }, curve, false, ["verify"]);
      if (await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, signature, signed)) return true;
    } catch {
      console.warn("[host apps] a public key can't be used");
    }
  }
  return false;
}

function readObject(part: string): Record<string, unknown> | null {
  const bytes = decode(part);
  if (!bytes) return null;
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown> | null) : null;
  } catch {
    return null;
  }
}

function decode(part: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[\w-]+$/.test(part)) return null;
  try {
    const text = atob(part.replace(/-/g, "+").replace(/_/g, "/"));
    return Uint8Array.from(text, (char) => char.charCodeAt(0));
  } catch {
    return null;
  }
}
