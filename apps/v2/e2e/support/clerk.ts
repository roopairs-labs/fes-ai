import { createSign, generateKeyPairSync } from "node:crypto";

import { CLERK_HOST } from "./server";

/* Clerk's side of sign-in: the key that signs a session and the documents the
   backend reads to check it. The backend runs its real check. */

export const ISSUER = `https://${CLERK_HOST}`;

export const PLATFORM_ADMIN_ID = "user_e2e_platform_admin";

const KEY_ID = "e2e";
/** How Clerk marks a session's token. Its library takes no other from a cookie. */
const SESSION_TOKEN = "cl_B7d4PD111AAA";
const HOUR_S = 60 * 60;

/* New on every start, so a session from one run means nothing in the next. */
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });

const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");

/** A session token shaped like the one Clerk signs for Convex. It has no email
 *  or name, so the backend has to look those up. */
export function sessionToken(userId: string, sessionId = `sess_${userId}`): string {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: "RS256", typ: "JWT", kid: KEY_ID, cat: SESSION_TOKEN };
  const claims = {
    iss: ISSUER,
    sub: userId,
    aud: "convex",
    sid: sessionId,
    iat: now,
    nbf: now - 10,
    exp: now + HOUR_S,
    /* Our own staff's role rides the token, as it does in production. */
    ...(userId === PLATFORM_ADMIN_ID ? { role: "admin" } : {}),
  };
  const unsigned = `${encode(header)}.${encode(claims)}`;
  return `${unsigned}.${createSign("RSA-SHA256").update(unsigned).sign(privateKey, "base64url")}`;
}

const DOCUMENTS: Record<string, object> = {
  "/.well-known/openid-configuration": {
    issuer: ISSUER,
    authorization_endpoint: `${ISSUER}/oauth/authorize`,
    jwks_uri: `${ISSUER}/.well-known/jwks.json`,
    response_types_supported: ["code"],
    subject_types_supported: ["public"],
    id_token_signing_alg_values_supported: ["RS256"],
  },
  "/.well-known/jwks.json": {
    keys: [{ ...publicKey.export({ format: "jwk" }), alg: "RS256", use: "sig", kid: KEY_ID }],
  },
};

export function answerClerk(request: Request): Response {
  const document = DOCUMENTS[new URL(request.url).pathname];
  return document ? Response.json(document) : new Response("Not found", { status: 404 });
}
