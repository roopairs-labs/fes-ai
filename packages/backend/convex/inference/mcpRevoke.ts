import { callOutbound, isTransientStatus } from "../outbound/call";
import { type AuthServerMetadata, discoverAuthServer, UnreachableError } from "./mcpOAuth";
import { assertSafeFetchUrl } from "./urlSafety";

const REVOKE_TIMEOUT_MS = 15_000;

/** "cannot-revoke" is final: the app has no way to do it, or said no.
 *  "no-answer" may be different later. */
export type RevokeAnswer = "revoked" | "cannot-revoke" | "no-answer";

type SignIn = {
  serverUrl: string;
  /** Where the tokens came from. */
  tokenEndpoint: string;
  clientId: string;
  clientSecret?: string;
  accessToken?: string;
  refreshToken?: string;
};

/**
 * Ask an app we connect to directly to revoke a sign-in (RFC 7009). The
 * address comes from the app's own sign-in details, read now. Only the server
 * that issued the tokens is asked: an address anywhere else can't be used.
 */
export async function revokeSignIn(signIn: SignIn): Promise<RevokeAnswer> {
  let details: AuthServerMetadata;
  try {
    details = await discoverAuthServer(signIn.serverUrl);
  } catch (error) {
    return error instanceof UnreachableError ? "no-answer" : "cannot-revoke";
  }
  const { revocationEndpoint, tokenEndpoint } = details;
  const issuedBy = new URL(signIn.tokenEndpoint).origin;
  const sameServer = [tokenEndpoint, revocationEndpoint].every(
    (address) => address && URL.canParse(address) && new URL(address).origin === issuedBy,
  );
  if (!revocationEndpoint || !sameServer) return "cannot-revoke";
  try {
    assertSafeFetchUrl(revocationEndpoint);
  } catch {
    return "cannot-revoke";
  }

  // The refresh token first: it can make new access tokens.
  const answers: RevokeAnswer[] = [];
  for (const kind of ["refresh_token", "access_token"] as const) {
    const token = kind === "refresh_token" ? signIn.refreshToken : signIn.accessToken;
    if (token) answers.push(await revokeToken(revocationEndpoint, kind, token, signIn));
  }
  if (answers.includes("no-answer")) return "no-answer";
  return answers.length > 0 && answers.every((answer) => answer === "revoked") ? "revoked" : "cannot-revoke";
}

async function revokeToken(
  endpoint: string,
  kind: "refresh_token" | "access_token",
  token: string,
  { clientId, clientSecret }: SignIn,
): Promise<RevokeAnswer> {
  try {
    const status = await callOutbound(
      "Sign-in server",
      async (signal) => {
        const response = await fetch(endpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            Accept: "application/json",
            ...(clientSecret ? { Authorization: `Basic ${btoa(`${clientId}:${clientSecret}`)}` } : {}),
          },
          body: new URLSearchParams({ token, token_type_hint: kind, client_id: clientId }).toString(),
          // Never followed: it would carry the token to an unchecked address.
          redirect: "manual",
          signal,
        });
        return response.status;
      },
      { timeoutMs: REVOKE_TIMEOUT_MS },
    );
    if (status === 200) return "revoked";
    return isTransientStatus(status) ? "no-answer" : "cannot-revoke";
  } catch {
    return "no-answer";
  }
}
