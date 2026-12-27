// OAuth 2.1 client for remote MCP servers: metadata discovery, Dynamic Client
// Registration (RFC 7591), the authorization-code + PKCE flow, and token
// refresh. All over `fetch` + Web Crypto so it stays in Convex's default
// runtime (no Node), same as the rest of the inference layer.
//
// We support DCR only: the user clicks "Connect", we discover the server's
// authorization server, register a public client, and send them through the
// consent flow. Servers that don't advertise OAuth metadata or DCR can't be
// connected this way (they can still use static headers).

import { ConvexError } from "convex/values";

import { isAccessDenial } from "../membership/accessGate";
import { callOutbound, OutboundTimeoutError } from "../outbound/call";
import { decryptSecret } from "./crypto";
import { joinScopes } from "./missingPermission";
import { assertSafeFetchUrl, readTextCapped, ResponseTooLargeError } from "./urlSafety";

const DISCOVERY_TIMEOUT_MS = 8_000;
/** OAuth metadata, registration and token answers are small JSON. */
const MAX_OAUTH_BODY_BYTES = 1024 * 1024;
/** Discovery and registration follow at most this many redirects, each one
 *  re-checked. */
const MAX_DISCOVERY_REDIRECTS = 3;
/** The permission that lets a sign-in be renewed without the person. */
const STAY_SIGNED_IN = "offline_access";

export type AuthServerMetadata = {
  /** The authorization server's name, exactly as its document writes it. */
  issuer: string;
  /** Whether it says it sends that name back with every answer. */
  returnsIssuer: boolean;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  registrationEndpoint?: string;
  /** What a sign-in asks permission for, when the documents name anything. */
  scopesSupported?: string[];
  /** The canonical resource indicator (RFC 8707) to bind tokens to. */
  resource: string;
};

export type OAuthTokens = {
  accessToken: string;
  refreshToken?: string;
  /** Absolute expiry in ms epoch, when the server reported `expires_in`. */
  expiresAt?: number;
  /** What the person allowed, when that isn't exactly what was asked for. */
  scope?: string;
};

// --- base64url + PKCE helpers ----------------------------------------------

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** A random URL-safe token (state, or a PKCE code verifier). */
export function randomToken(byteLength = 32): string {
  const bytes = crypto.getRandomValues(new Uint8Array(byteLength));
  return bytesToBase64Url(bytes);
}

/** PKCE S256 challenge for a verifier: base64url(SHA-256(verifier)). */
export async function codeChallengeS256(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(verifier),
  );
  return bytesToBase64Url(new Uint8Array(digest));
}

/**
 * A request that shares its time limit with others. Null means no answer came.
 * Convex's fetch ignores a stop signal that was set before the call, so past
 * the limit this sends nothing. Such a request would wait until its connection
 * gives up.
 */
const fetchInTime = async (address: URL, init: RequestInit & { signal: AbortSignal }) =>
  init.signal.aborted ? null : await fetch(address.toString(), init).catch(() => null);

// --- why a sign-in can't start ----------------------------------------------

const isBusyOrDown = (status: number) => status === 408 || status === 429 || status >= 500;
/** A server that didn't answer. That can pass by itself. */
class UnreachableError extends Error {
  constructor(readonly host: string, advice = "Try again in a moment.") {
    super(`Couldn't reach ${host}. ${advice}`);
    this.name = "UnreachableError";
  }
}
const NOT_APPROVED =
  "This service only lets approved apps sign in, and FES AI isn't approved there yet. If it offers an API key, use that instead.";

/** An address from a server's sign-in details. Those have to be public https,
 *  like the server's own. */
function signInAddress(raw: string): URL {
  try {
    return assertSafeFetchUrl(raw);
  } catch {
    throw new Error(
      "OAuth won't work with this server. Its sign-in details use an address FES AI can't open.",
    );
  }
}

// --- discovery --------------------------------------------------------------

/** One round of lookups: when to give up, and the last host that was busy,
 *  down or out of reach. */
type Lookups = { signal: AbortSignal; down?: string };

/**
 * GET a discovery document. Redirects are followed by hand, never by fetch:
 * each hop must pass assertSafeFetchUrl (https, public host) and there are at
 * most MAX_DISCOVERY_REDIRECTS of them, so a public server can't bounce the
 * request to an internal address. Nothing secret is sent, so a hop may change
 * site. Any failure (a refused hop included) reads as "no document here", and
 * `lookups` keeps the host when trying again could help.
 */
async function fetchJson(
  url: string,
  lookups: Lookups,
): Promise<Record<string, unknown> | null> {
  try {
    let target = assertSafeFetchUrl(url);
    for (let hop = 0; ; hop += 1) {
      const res = await fetchInTime(target, {
        headers: { Accept: "application/json" },
        redirect: "manual",
        signal: lookups.signal,
      });
      if (!res || isBusyOrDown(res.status)) {
        lookups.down = target.host;
        return null;
      }
      if (res.status >= 300 && res.status < 400) {
        await res.body?.cancel().catch(() => {});
        const location = res.headers.get("location");
        if (!location || hop >= MAX_DISCOVERY_REDIRECTS) return null;
        target = assertSafeFetchUrl(new URL(location, target).toString());
        continue;
      }
      // An opaque redirect (no readable Location) can't be checked: refuse.
      if (res.type === "opaqueredirect" || !res.ok) return null;
      const data = JSON.parse(await readTextCapped(res, MAX_OAUTH_BODY_BYTES)) as unknown;
      return data && typeof data === "object" ? (data as Record<string, unknown>) : null;
    }
  } catch {
    return null;
  }
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}

const withoutLastSlash = (text: string) => text.replace(/\/$/, "");

/** The permissions a document lists, or undefined when it names none. */
function scopeNames(list: unknown): string[] | undefined {
  const names = Array.isArray(list) ? list.flatMap((name) => asString(name) ?? []) : [];
  return names.length > 0 ? names : undefined;
}

/** What a sign-in asks permission for: what the MCP server says it needs, plus
 *  staying signed in where that's offered. A server that doesn't say gets
 *  everything its sign-in server lists. */
function scopesToAskFor(needs: unknown, offers: unknown): string[] | undefined {
  const needed = scopeNames(needs);
  const offered = scopeNames(offers);
  if (!needed) return offered;
  const staySignedIn = offered?.includes(STAY_SIGNED_IN) ? [STAY_SIGNED_IN] : [];
  return [...new Set([...needed, ...staySignedIn])];
}

/** Whether the resource a server names takes in the address the person saved:
 *  the same origin, and the saved path or a parent of it. It's sent on as
 *  written, so a user name, a password or a `#` rules it out. */
function covers(resource: string, saved: URL): boolean {
  try {
    const named = new URL(resource);
    return (
      named.origin === saved.origin &&
      !named.username &&
      !named.password &&
      !resource.includes("#") &&
      `${withoutLastSlash(saved.pathname)}/`.startsWith(`${withoutLastSlash(named.pathname)}/`)
    );
  } catch {
    return false;
  }
}

/**
 * Discover the authorization server for an MCP endpoint. Tries OAuth Protected
 * Resource Metadata (RFC 9728) to find the authorization server, then that
 * server's metadata (RFC 8414 / OpenID Connect discovery) for the endpoints.
 * Falls back to treating the resource origin as its own authorization server.
 * A document counts only when it is about the address it was asked for.
 */
export async function discoverAuthServer(
  mcpUrl: string,
): Promise<AuthServerMetadata> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DISCOVERY_TIMEOUT_MS);
  const lookups: Lookups = { signal: controller.signal };
  try {
    const url = assertSafeFetchUrl(mcpUrl);
    const origin = url.origin;
    const pathSuffix = url.pathname && url.pathname !== "/" ? url.pathname : "";

    // 1. Protected Resource Metadata → which authorization server to use.
    const prm =
      (await fetchJson(
        `${origin}/.well-known/oauth-protected-resource${pathSuffix}`,
        lookups,
      )) ?? (await fetchJson(`${origin}/.well-known/oauth-protected-resource`, lookups));

    const authServers = prm?.authorization_servers;
    const authServerUrl =
      (Array.isArray(authServers) && asString(authServers[0])) || origin;
    const resource = asString(prm?.resource) ?? mcpUrl;
    if (!covers(resource, url)) {
      throw new Error(
        "Check the server URL. This server's sign-in details are for a different address.",
      );
    }

    // 2. Authorization Server Metadata → the actual endpoints. Try the RFC 8414
    // and OpenID Connect well-known locations against the discovered server.
    // authServerUrl is provider-controlled (it came back in the PRM response),
    // so re-validate it before we fetch it.
    const asBase = signInAddress(authServerUrl);
    const asOrigin = asBase.origin;
    const asPath = withoutLastSlash(asBase.pathname);
    // Each place to look, with the name the document has to carry there.
    const candidates: [address: string, name: string][] = [
      [`${asOrigin}/.well-known/oauth-authorization-server${asPath}`, authServerUrl],
      [`${asOrigin}/.well-known/openid-configuration${asPath}`, authServerUrl],
    ];
    if (asPath) {
      candidates.push(
        [`${asOrigin}${asPath}/.well-known/openid-configuration`, authServerUrl],
        [`${asOrigin}/.well-known/oauth-authorization-server`, asOrigin],
        [`${asOrigin}/.well-known/openid-configuration`, asOrigin],
      );
    }

    let meta: Record<string, unknown> | null = null;
    let issuer = authServerUrl;
    let misnamed = false;
    for (const [address, name] of candidates) {
      const found = await fetchJson(address, lookups);
      if (!found?.authorization_endpoint || !found.token_endpoint) continue;
      issuer = asString(found.issuer) ?? name;
      if (withoutLastSlash(issuer) === withoutLastSlash(name)) {
        meta = found;
        break;
      }
      misnamed = true;
    }

    const authorizationEndpoint = asString(meta?.authorization_endpoint);
    const tokenEndpoint = asString(meta?.token_endpoint);
    if (!authorizationEndpoint || !tokenEndpoint) {
      const down = lookups.down ?? (lookups.signal.aborted ? asBase.host : undefined);
      if (down) {
        // At the address the person typed, the usual cause is a typo.
        const typed = down === url.host;
        throw new UnreachableError(
          down,
          typed ? "Check the server URL, or try again in a moment." : undefined,
        );
      }
      throw new Error(
        misnamed
          ? "OAuth won't work with this server. Its sign-in details don't match its address."
          : "This server doesn't offer OAuth. Set it up again without OAuth, and add an API key if it needs one.",
      );
    }
    const registrationEndpoint = asString(meta?.registration_endpoint);
    // These endpoints are provider-controlled; we POST secrets to the token /
    // registration ones and send the user to the authorization one. Make sure
    // they're public https before we trust them.
    signInAddress(authorizationEndpoint);
    signInAddress(tokenEndpoint);
    if (registrationEndpoint) signInAddress(registrationEndpoint);

    return {
      issuer,
      returnsIssuer: meta?.authorization_response_iss_parameter_supported === true,
      authorizationEndpoint,
      tokenEndpoint,
      registrationEndpoint,
      scopesSupported: scopesToAskFor(prm?.scopes_supported, meta?.scopes_supported),
      resource,
    };
  } finally {
    clearTimeout(timer);
    if (!controller.signal.aborted) controller.abort();
  }
}

// --- dynamic client registration -------------------------------------------

export type RegisteredClient = {
  clientId: string;
  clientSecret?: string;
  /** What the sign-in asks permission for. Registration can narrow what the
   *  server lists, but not what `alsoAsk` adds. */
  scope?: string;
};

/**
 * A readable failure for a DCR error response. Some servers only take the apps
 * they know (Claude, Cursor, ...): they refuse our callback address, or ask for
 * a token before they register anyone. We can't register our way around that,
 * so say so plainly instead of echoing raw JSON.
 */
function registrationFailure(status: number, text: string): Error {
  let code: string | undefined;
  let description: string | undefined;
  try {
    const data = JSON.parse(text) as Record<string, unknown>;
    code = asString(data.error);
    description = asString(data.error_description);
  } catch {
    // Not JSON: the status is all there is to say.
  }
  if (code === "invalid_redirect_uri" || status === 401 || status === 403) {
    return new Error(NOT_APPROVED);
  }
  return new Error(
    `The server turned FES AI down${description ? `: ${description.slice(0, 200)}` : ` (HTTP ${status}).`}`,
  );
}

/** Register a public client via Dynamic Client Registration (RFC 7591). */
export async function registerClient({
  registrationEndpoint,
  redirectUri,
  scope,
  alsoAsk,
}: {
  registrationEndpoint: string;
  redirectUri: string;
  scope?: string;
  /** More permissions to ask for: see discoverAndRegister. */
  alsoAsk?: string;
}): Promise<RegisteredClient> {
  // Every hop below stays on this host.
  const { host } = assertSafeFetchUrl(registrationEndpoint);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DISCOVERY_TIMEOUT_MS);
  try {
    // Redirects are followed by hand: only a same-origin 307 or 308 (which
    // keep the method and body, e.g. a trailing-slash fix), at most
    // MAX_DISCOVERY_REDIRECTS hops, each re-checked. Anything else (301, 302,
    // 303, another site, an opaque redirect) is refused, never re-posted.
    const register = async (requestScope?: string) => {
      const body = JSON.stringify({
        client_name: "FES AI",
        redirect_uris: [redirectUri],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
        ...(requestScope ? { scope: requestScope } : {}),
      });
      let target = assertSafeFetchUrl(registrationEndpoint);
      for (let hop = 0; ; hop += 1) {
        const res = await fetchInTime(target, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          signal: controller.signal,
          body,
          redirect: "manual",
        });
        if (!res || isBusyOrDown(res.status)) throw new UnreachableError(host);
        if (res.type !== "opaqueredirect" && (res.status < 300 || res.status >= 400)) {
          return res;
        }
        await res.body?.cancel().catch(() => {});
        const location = res.headers.get("location");
        const next = location ? new URL(location, target) : null;
        if (
          (res.status !== 307 && res.status !== 308) ||
          !next ||
          next.origin !== target.origin ||
          hop >= MAX_DISCOVERY_REDIRECTS
        ) {
          throw new Error(
            `Client registration redirected (HTTP ${res.status}) instead of answering.`,
          );
        }
        target = assertSafeFetchUrl(next.toString());
      }
    };
    const readBody = (res: Response) =>
      readTextCapped(res, MAX_OAUTH_BODY_BYTES).catch(() => "");

    let more = alsoAsk;
    let requestedScope = joinScopes(scope, more) || undefined;
    let res = await register(requestedScope);
    if (res.status === 400 && requestedScope !== scope) {
      // The sign-in server may have dropped one of the others since.
      more = undefined;
      requestedScope = scope;
      res = await register(scope);
    }
    if (!res.ok && scope && res.status === 400) {
      // Some servers advertise scopes_supported that DCR clients aren't allowed
      // to request (invalid_scope). Retry scopeless and let the server assign
      // its defaults.
      const text = await readBody(res);
      if (!text.includes("invalid_scope")) {
        throw registrationFailure(res.status, text);
      }
      requestedScope = undefined;
      res = await register(undefined);
    }
    if (!res.ok) {
      const text = await readBody(res);
      throw registrationFailure(res.status, text);
    }
    // Too large or not JSON is as good as no answer: there is no client ID in it.
    const data = await readTextCapped(res, MAX_OAUTH_BODY_BYTES)
      .then((text) => JSON.parse(text) as Record<string, unknown> | null)
      .catch(() => null);
    if (!data && controller.signal.aborted) throw new UnreachableError(host);
    const clientId = asString(data?.client_id);
    if (!clientId) {
      throw new Error("OAuth won't work with this server. It didn't give FES AI a client ID.");
    }
    return {
      clientId,
      clientSecret: asString(data?.client_secret),
      scope: joinScopes(asString(data?.scope) ?? requestedScope, more) || undefined,
    };
  } finally {
    clearTimeout(timer);
    if (!controller.signal.aborted) controller.abort();
  }
}

/**
 * The front half of every "Connect" flow: discover the authorization server
 * for an MCP endpoint and register a client for `redirectUri`. Failures here
 * are user-actionable (bad URL, no DCR, Whirl not on the server's client
 * allowlist), and Convex redacts plain `Error` messages to "Server Error" in
 * production — so anything thrown is wrapped in a ConvexError, whose payload
 * survives to the browser.
 */
export async function discoverAndRegister({
  mcpUrl,
  redirectUri,
  alsoAsk,
  ownUrl = true,
}: {
  mcpUrl: string;
  redirectUri: string;
  /** Permissions to ask for besides the ones the server lists: what the last
   *  sign-in had, and what the server said was missing. */
  alsoAsk?: string;
  /** Whether the person typed the URL. For a store app, somebody else did. */
  ownUrl?: boolean;
}): Promise<{ meta: AuthServerMetadata; client: RegisteredClient }> {
  try {
    const meta = await discoverAuthServer(mcpUrl);
    if (!meta.registrationEndpoint) throw new Error(NOT_APPROVED);
    const client = await registerClient({
      registrationEndpoint: meta.registrationEndpoint,
      redirectUri,
      scope: meta.scopesSupported?.join(" "),
      alsoAsk,
    });
    return { meta, client };
  } catch (error) {
    if (error instanceof ConvexError) throw error;
    const reason =
      error instanceof Error ? error.message : "Couldn't set up sign-in for this server.";
    if (ownUrl) throw new ConvexError(reason);
    if (error instanceof UnreachableError) {
      throw new ConvexError(new UnreachableError(error.host).message);
    }
    console.warn(`[mcp] Connect failed at ${new URL(mcpUrl).host}: ${reason}`);
    throw new ConvexError(
      "This connection can't be set up right now. Ask your workspace admin for help.",
    );
  }
}

// --- authorization URL + token exchange ------------------------------------

export function buildAuthorizationUrl({
  authorizationEndpoint,
  clientId,
  redirectUri,
  scope,
  state,
  codeChallenge,
  resource,
}: {
  authorizationEndpoint: string;
  clientId: string;
  redirectUri: string;
  scope?: string;
  state: string;
  codeChallenge: string;
  resource?: string;
}): string {
  const url = new URL(authorizationEndpoint);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("state", state);
  url.searchParams.set("code_challenge", codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  if (scope) url.searchParams.set("scope", scope);
  if (resource) url.searchParams.set("resource", resource);
  return url.toString();
}

/** What a callback says when answerIsFrom turns an answer down. */
export const UNCONFIRMED_ANSWER =
  "Nothing was connected. We couldn't confirm which service this sign-in came from.";

/**
 * Whether the answer to a sign-in came from the server the person was sent to.
 * Checked before anything in the answer is used or shown. The name in it
 * (`iss`) has to be the one noted when the sign-in started, character for
 * character, and appear once. It may be left out, unless the server said it
 * always sends it.
 */
export function answerIsFrom(
  { issuer, returnsIssuer }: { issuer?: string; returnsIssuer?: boolean },
  answer: URLSearchParams,
): boolean {
  if (!issuer) return false;
  const names = answer.getAll("iss");
  return names.length === 0 ? !returnsIssuer : names.length === 1 && names[0] === issuer;
}

/** How a token request goes out: a gated fetch (membership/accessGate
 *  gatedFetch) and the caller's abort signal, when there is a user to gate. */
export type TokenTransport = { fetch?: typeof fetch; signal?: AbortSignal };

/**
 * A token request whose outcome we can't know: it was lost in flight (a
 * network error or abort after it was handed to fetch, so the provider may
 * have rotated the refresh token), or the endpoint answered with a redirect,
 * a 5xx (or 408/429), a body that isn't JSON, or neither a token nor an OAuth
 * error. Not proof the grant is dead, so callers must not mark the sign-in
 * expired; they skip this use and revalidate next time. Only
 * TokenRequestRejectedError means the grant is gone.
 */
export class TokenRequestUnknownError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "TokenRequestUnknownError";
  }
}

/**
 * The token endpoint answered with an OAuth error (RFC 6749 section 5.2): a
 * 4xx, or a 2xx some providers use, whose JSON body has a string `error`
 * such as `invalid_grant`. The only answer that proves the grant is dead, so
 * the only one callers may treat as an expired sign-in.
 */
export class TokenRequestRejectedError extends Error {
  constructor(
    readonly error: string,
    readonly status: number,
    description?: string,
  ) {
    super(
      `Token request was rejected (HTTP ${status}): ${error}${
        description ? `: ${description.slice(0, 200)}` : ""
      }`,
    );
    this.name = "TokenRequestRejectedError";
  }
}

/**
 * Whether two stored ciphers hold the same refresh token. Every write
 * re-encrypts with a fresh IV, so equal plaintext, not equal cipher, is what
 * "the row still holds the token this refresh started from" means: a refresh
 * whose provider kept the same refresh token re-saves it under a new cipher,
 * and an overlapping refresh that did rotate must still be allowed to save
 * over it. Both sides are always decrypted: a cipher that won't decrypt
 * (malformed, or under another key) never matches, even an identical one.
 * Pair it with the grant generation (mcpServerRevision, which folds in
 * authRevision): a reconnect can hand back the same token value.
 */
export async function sameStoredRefreshToken(
  stored: string | undefined,
  expected: string | undefined,
): Promise<boolean> {
  if (!stored || !expected) return false;
  try {
    const storedToken = await decryptSecret(stored);
    const expectedToken =
      stored === expected ? storedToken : await decryptSecret(expected);
    return Boolean(storedToken) && storedToken === expectedToken;
  } catch {
    return false;
  }
}

/**
 * A refresh worked, but the row no longer holds the grant that was refreshed
 * (a reconnect, a disconnect or another refresh landed first) or its owner's
 * seat ended, so the new tokens were not saved (mcpOAuthFlow
 * updateOAuthTokens answered "stale"). Not an expired sign-in: callers sit
 * this use out and leave the row alone.
 */
export class GrantChangedError extends Error {
  constructor() {
    super("The integration's sign-in changed while it was being refreshed.");
    this.name = "GrantChangedError";
  }
}

/** The OAuth `error` code in a token answer's body, if it has one. */
function oauthErrorIn(body: unknown): { error: string; description?: string } | null {
  if (!body || typeof body !== "object") return null;
  const record = body as Record<string, unknown>;
  const error = asString(record.error);
  if (!error) return null;
  const description = asString(record.error_description);
  return { error, ...(description ? { description } : {}) };
}

/** One token request, its answer included. Longer than discovery gets, because
 *  a renewal we give up on may still have replaced the stored refresh token. */
const TOKEN_TIMEOUT_MS = 15_000;

/**
 * Send one token request, and never the same one again: a code works once, and
 * a refresh token the server has already replaced can end the sign-in.
 */
async function postToken(
  tokenEndpoint: string,
  params: Record<string, string | undefined>,
  clientSecret?: string,
  transport: TokenTransport = {},
): Promise<OAuthTokens> {
  try {
    return await callOutbound(
      "Sign-in server",
      (signal) => requestToken(tokenEndpoint, params, clientSecret, { ...transport, signal }),
      { timeoutMs: TOKEN_TIMEOUT_MS, signal: transport.signal },
    );
  } catch (error) {
    if (!(error instanceof OutboundTimeoutError)) throw error;
    throw new TokenRequestUnknownError(
      "The sign-in server took too long to answer. Try connecting again.",
      { cause: error },
    );
  }
}

async function requestToken(
  tokenEndpoint: string,
  params: Record<string, string | undefined>,
  clientSecret: string | undefined,
  transport: TokenTransport,
): Promise<OAuthTokens> {
  assertSafeFetchUrl(tokenEndpoint);
  const body = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) body.set(key, value);
  }
  const headers: Record<string, string> = {
    "Content-Type": "application/x-www-form-urlencoded",
    Accept: "application/json",
  };
  // Confidential clients (DCR handed us a secret) authenticate at the token
  // endpoint; public clients rely on PKCE alone.
  if (clientSecret && params.client_id) {
    headers.Authorization = `Basic ${btoa(`${params.client_id}:${clientSecret}`)}`;
  }

  const send = transport.fetch ?? fetch;
  let res: Response;
  try {
    res = await send(tokenEndpoint, {
      method: "POST",
      headers,
      body: body.toString(),
      // Never follow: a redirect would carry the grant and client secret to
      // a host that was never checked (assertSafeFetchUrl, the access gate).
      redirect: "manual",
      ...(transport.signal ? { signal: transport.signal } : {}),
    });
  } catch (error) {
    // An access denial from the gate fires before anything is sent and keeps
    // its own meaning; the turn's own abort is rethrown as-is for the caller.
    if (isAccessDenial(error) || transport.signal?.aborted) throw error;
    throw new TokenRequestUnknownError("Token request didn't get an answer.", {
      cause: error,
    });
  }
  if (res.type === "opaqueredirect" || (res.status >= 300 && res.status < 400)) {
    throw new TokenRequestUnknownError(
      `Token endpoint redirected (HTTP ${res.status}) instead of answering.`,
    );
  }
  // Only an OAuth error answer proves the grant is dead. A 5xx, a 408 or
  // 429, a body that isn't JSON, or an answer with neither a token nor an
  // OAuth error says nothing about the grant: outcome unknown, so the caller
  // sits this use out instead of asking the user to reconnect.
  let data: unknown;
  try {
    data = JSON.parse(await readTextCapped(res, MAX_OAUTH_BODY_BYTES));
  } catch (error) {
    if (transport.signal?.aborted) throw error;
    throw new TokenRequestUnknownError(
      error instanceof ResponseTooLargeError
        ? `Token endpoint answered HTTP ${res.status} with a body too large to read.`
        : `Token endpoint answered HTTP ${res.status} with a body that isn't JSON.`,
      { cause: error },
    );
  }
  const record =
    data && typeof data === "object" ? (data as Record<string, unknown>) : {};
  const accessToken = asString(record.access_token);
  if (!res.ok || !accessToken) {
    const oauthError = oauthErrorIn(record);
    // A 4xx is the endpoint's own refusal; 408 and 429 are about the
    // request, not the grant. Some providers answer an OAuth error with 200.
    const refusal =
      res.ok ||
      (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429);
    if (oauthError && refusal) {
      throw new TokenRequestRejectedError(oauthError.error, res.status, oauthError.description);
    }
    throw new TokenRequestUnknownError(
      res.ok
        ? "Token response had no access_token."
        : `Token request failed (HTTP ${res.status}) without an OAuth error answer.`,
    );
  }
  const expiresIn =
    typeof record.expires_in === "number" ? record.expires_in : undefined;
  return {
    accessToken,
    refreshToken: asString(record.refresh_token),
    expiresAt: expiresIn ? Date.now() + expiresIn * 1000 : undefined,
    scope: asString(record.scope),
  };
}

/** Exchange an authorization code for tokens (callback step). */
export async function exchangeCode({
  tokenEndpoint,
  clientId,
  clientSecret,
  code,
  codeVerifier,
  redirectUri,
  resource,
}: {
  tokenEndpoint: string;
  clientId: string;
  clientSecret?: string;
  code: string;
  codeVerifier: string;
  redirectUri: string;
  resource?: string;
}): Promise<OAuthTokens> {
  return postToken(
    tokenEndpoint,
    {
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
      client_id: clientId,
      code_verifier: codeVerifier,
      resource,
    },
    clientSecret,
  );
}

/**
 * Trade a refresh token for a fresh access token. It names no permissions, so
 * the new token keeps the ones the person allowed (RFC 6749, section 6). Those
 * can be more or fewer than Connect asked for.
 */
export async function refreshAccessToken({
  tokenEndpoint,
  clientId,
  clientSecret,
  refreshToken,
  resource,
  transport,
}: {
  tokenEndpoint: string;
  clientId: string;
  clientSecret?: string;
  refreshToken: string;
  resource?: string;
  transport?: TokenTransport;
}): Promise<OAuthTokens> {
  const tokens = await postToken(
    tokenEndpoint,
    {
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: clientId,
      resource,
    },
    clientSecret,
    transport,
  );
  // Some servers omit the refresh token on refresh; keep reusing the old one.
  return { ...tokens, refreshToken: tokens.refreshToken ?? refreshToken };
}

// --- bearer resolution ------------------------------------------------------

export type DecryptedOAuth = {
  accessToken?: string;
  refreshToken?: string;
  expiresAt?: number;
  tokenEndpoint: string;
  clientId: string;
  clientSecret?: string;
  resource?: string;
  scope?: string;
};

/** Treat a token as expired this far before its real expiry. */
const REFRESH_SKEW_MS = 60_000;

/**
 * Return a usable access token for an OAuth server, refreshing first when the
 * current one is missing or about to expire. `onRefreshed` persists the new
 * tokens (re-encrypting them) before they're handed back, and throws
 * GrantChangedError when the save was refused as stale, so a token for a
 * grant the row no longer holds is never used. Returns null when the server
 * has never been connected and can't be refreshed.
 */
export async function resolveBearer(
  oauth: DecryptedOAuth,
  onRefreshed: (tokens: OAuthTokens) => Promise<void>,
  /** The refresh POST goes out through this (gate plus abort signal). */
  transport?: TokenTransport,
): Promise<string | null> {
  const valid =
    oauth.accessToken &&
    (!oauth.expiresAt || oauth.expiresAt > Date.now() + REFRESH_SKEW_MS);
  if (valid) return oauth.accessToken!;

  if (oauth.refreshToken) {
    const tokens = await refreshAccessToken({
      tokenEndpoint: oauth.tokenEndpoint,
      clientId: oauth.clientId,
      clientSecret: oauth.clientSecret,
      refreshToken: oauth.refreshToken,
      resource: oauth.resource,
      ...(transport ? { transport } : {}),
    });
    await onRefreshed(tokens);
    return tokens.accessToken;
  }

  // No refresh token: fall back to whatever access token we have (may be valid
  // for non-expiring grants), otherwise signal "not connected".
  return oauth.accessToken ?? null;
}
