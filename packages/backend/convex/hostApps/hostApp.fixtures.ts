import type { HostApp } from "./config";
import { PASS_TYPE } from "./pass";

/* A made-up host app that signs passes, for the tests here and in the browser. */

export const ISSUER = "https://acme-jobs.example";
export const COMPANY = "42";

const CURVE = { name: "ECDSA", namedCurve: "P-256" };

const encode = (value: string | object) =>
  toBase64Url(new TextEncoder().encode(typeof value === "string" ? value : JSON.stringify(value)));

function toBase64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function makeKeys() {
  const { privateKey, publicKey } = await crypto.subtle.generateKey(CURVE, true, ["sign", "verify"]);
  return { privateKey, publicKey: await crypto.subtle.exportKey("jwk", publicKey) };
}

export const acmeJobs = (origin: string, ...publicKeys: JsonWebKey[]): HostApp => ({
  issuer: ISSUER,
  name: "Acme Jobs",
  origin,
  publicKeys,
});

/** What a good pass says, for this person and right now. */
export function goodClaims(audience: string, sub: string, now = Date.now()) {
  const iat = Math.floor(now / 1000);
  return { iss: ISSUER, aud: audience, sub, company: COMPANY, jti: crypto.randomUUID(), iat, exp: iat + 30 };
}

/** What a notice says: AI is on or off in the company, as of now or of `at`. */
export function noticeClaims(audience: string, ai: "on" | "off", { company = COMPANY, at = Date.now() } = {}) {
  const iat = Math.floor(Date.now() / 1000);
  return { iss: ISSUER, aud: audience, company, ai, at, jti: crypto.randomUUID(), iat, exp: iat + 60 };
}

export async function signPass(
  privateKey: CryptoKey,
  claims: object,
  header: object = { alg: "ES256", typ: PASS_TYPE },
): Promise<string> {
  const unsigned = `${encode(header)}.${encode(claims)}`;
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    privateKey,
    new TextEncoder().encode(unsigned),
  );
  return `${unsigned}.${toBase64Url(new Uint8Array(signature))}`;
}
