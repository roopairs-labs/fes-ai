import { renewalSaysAiOff } from "../connectedApps/aiOffAnswer";
import { isComposioMcpUrl } from "../connectors/composioApi";
import { decryptSecret, encryptSecret } from "./crypto";
import type { McpHeader, McpServerConfig } from "./mcp";
import { isAccessDenial } from "../membership/accessGate";
import {
  GrantChangedError,
  resolveBearer,
  TokenRequestRejectedError,
  type OAuthTokens,
  type TokenTransport,
} from "./mcpOAuth";

/**
 * Turning the user's stored MCP server rows into callable configs — decrypting
 * headers, and refreshing an OAuth grant when it has aged out.
 *
 * This used to live inline in the stream loop, which was fine while the model
 * was the only thing that ever called an integration. Artifact data bindings
 * call them too, from a plain action with no stream around it, and the two
 * paths have to agree exactly on which servers are reachable — so it lives
 * here, and both import it.
 */

/** A stored server row, as the request-info query hands it over. */
export type StoredMcpServer = {
  id: string;
  /** Config revision (agentKit/binding.ts), carried onto the config so an
   *  approval binds to the server exactly as this turn resolved it. */
  revision?: string;
  /** Connector toolkit slug, for the read-only allowlist. */
  preset?: string;
  name: string;
  url: string;
  authMode?: string;
  /** A Composio connector: the org key is attached here, never stored. */
  composio?: boolean;
  headers: { key: string; valueCipher: string }[];
  oauth?: {
    clientId: string;
    clientSecretCipher?: string;
    tokenEndpoint: string;
    scope?: string;
    resource?: string;
    accessTokenCipher?: string;
    refreshTokenCipher?: string;
    expiresAt?: number;
    connected?: boolean;
  };
};

/** A server that was left out of one use: its sign-in has expired or couldn't
 *  be renewed this time, AI is turned off in the app, or it was disconnected,
 *  paused or changed since the reply started (connectors/stillConnected.ts). */
export type SkippedMcpServer = { id: string; name: string } & (
  | { signIn: "expired" | "not-renewed" }
  | { aiOff: true }
  | { gone: true }
);

/**
 * Resolve every server that can actually be reached right now. A server whose
 * grant is missing, or whose refresh fails, drops out rather than throwing:
 * one broken integration must never take down a turn (or a dashboard) that
 * doesn't depend on it.
 *
 * Dropping out quietly is what it must NOT do, though. A refresh that fails is
 * an expired sign-in — permanent until the user reconnects — and swallowing it
 * is how an integration ends up looking connected in settings while every
 * dashboard built on it renders an empty state. `onAuthExpired` is how that
 * gets recorded; callers with no way to persist can omit it.
 */
export async function resolveMcpServerConfigs(
  servers: StoredMcpServer[],
  {
    persistRefreshedTokens,
    onAuthExpired,
    onSkipped,
    fetch: tokenFetch,
    signal,
  }: {
    /** Saves a refreshed grant with compare-and-set (mcpOAuthFlow
     *  updateOAuthTokens): only while the row still holds the refresh token
     *  in `expectedRefreshTokenCipher`, is still on `expectedServerRevision`
     *  (the grant generation, authRevision included) and its owner is
     *  seated. "stale" means nothing was saved; the server then sits this
     *  use out. */
    persistRefreshedTokens: (args: {
      serverId: string;
      accessTokenCipher: string;
      refreshTokenCipher?: string;
      expiresAt?: number;
      expectedRefreshTokenCipher: string;
      expectedServerRevision?: string;
    }) => Promise<"updated" | "stale" | void>;
    /** The stored grant stopped working; the row needs a reconnect. When the
     *  provider rejected a refresh, `expectedRefreshTokenCipher` is the grant
     *  it rejected, and `expectedServerRevision` is always the generation
     *  this use resolved, so a row that has since moved on is left alone
     *  (markAuthExpired writes nothing without the revision). */
    onAuthExpired?: (args: {
      serverId: string;
      reason: string;
      expectedRefreshTokenCipher?: string;
      expectedServerRevision?: string;
    }) => Promise<void>;
    /** Names each connected server that is left out, and why, so a caller
     *  doesn't take it for one that isn't connected. */
    onSkipped?: (server: SkippedMcpServer) => void;
    /** Sends an OAuth refresh: the user's gated fetch (membership/accessGate
     *  gatedFetch), so a removed member's grant is never refreshed. A denial
     *  (or an abort) throws out of this call instead of reading as an
     *  expired sign-in, and the row is left alone. */
    fetch?: typeof fetch;
    /** Cancels a refresh in flight (the chat turn's abort signal). */
    signal?: AbortSignal;
  },
): Promise<McpServerConfig[]> {
  const transport: TokenTransport | undefined =
    tokenFetch || signal
      ? { ...(tokenFetch ? { fetch: tokenFetch } : {}), ...(signal ? { signal } : {}) }
      : undefined;
  const configs = await Promise.all(
    servers.map(async (server) => {
      if (server.authMode === "oauth") {
        const o = server.oauth;
        // No tokens at all is "never connected", not "expired" — the row
        // already says so, and shouting about it would be wrong.
        if (!o || (!o.accessTokenCipher && !o.refreshTokenCipher)) return null;
        try {
          const bearer = await resolveBearer(
            {
              accessToken: o.accessTokenCipher
                ? await decryptSecret(o.accessTokenCipher)
                : undefined,
              refreshToken: o.refreshTokenCipher
                ? await decryptSecret(o.refreshTokenCipher)
                : undefined,
              expiresAt: o.expiresAt,
              tokenEndpoint: o.tokenEndpoint,
              clientId: o.clientId,
              clientSecret: o.clientSecretCipher
                ? await decryptSecret(o.clientSecretCipher)
                : undefined,
              resource: o.resource,
              scope: o.scope,
            },
            async (tokens: OAuthTokens) => {
              // resolveBearer only refreshes with a refresh token, so the
              // cipher it came from is always set here.
              const saved = await persistRefreshedTokens({
                serverId: server.id,
                accessTokenCipher: await encryptSecret(tokens.accessToken),
                refreshTokenCipher: tokens.refreshToken
                  ? await encryptSecret(tokens.refreshToken)
                  : undefined,
                expiresAt: tokens.expiresAt,
                expectedRefreshTokenCipher: o.refreshTokenCipher ?? "",
                ...(server.revision ? { expectedServerRevision: server.revision } : {}),
              });
              if (saved === "stale") throw new GrantChangedError();
            },
            transport,
          );
          if (!bearer) {
            await onAuthExpired?.({
              serverId: server.id,
              reason: "Sign-in expired. Reconnect to keep using this.",
              ...(server.revision ? { expectedServerRevision: server.revision } : {}),
            });
            onSkipped?.({ id: server.id, name: server.name, signIn: "expired" });
            return null;
          }
          return {
            id: server.id,
            ...(server.revision ? { revision: server.revision } : {}),
            ...(server.preset ? { preset: server.preset } : {}),
            name: server.name,
            url: server.url,
            headers: [{ key: "Authorization", value: `Bearer ${bearer}` }],
          } satisfies McpServerConfig;
        } catch (error) {
          // Access ended or the turn stopped: not a dead grant. Say nothing
          // about the row and stop resolving.
          if (isAccessDenial(error) || signal?.aborted) throw error;
          // The app's own code for that, so the sign-in stays as it was.
          if (renewalSaysAiOff(server.url, error)) {
            onSkipped?.({ id: server.id, name: server.name, aiOff: true });
            return null;
          }
          // Only an OAuth error answer (invalid_grant and the like) proves
          // the grant is gone for good, so only that asks for a reconnect.
          if (error instanceof TokenRequestRejectedError) {
            await onAuthExpired?.({
              serverId: server.id,
              reason: `Sign-in expired: ${error.message}`,
              ...(o.refreshTokenCipher
                ? { expectedRefreshTokenCipher: o.refreshTokenCipher }
                : {}),
              ...(server.revision ? { expectedServerRevision: server.revision } : {}),
            });
            onSkipped?.({ id: server.id, name: server.name, signIn: "expired" });
            return null;
          }
          // Everything else says nothing about the grant: a refresh lost in
          // flight, redirected, answered 5xx or unreadable
          // (TokenRequestUnknownError), a row that moved on while we
          // refreshed (GrantChangedError), or a failure on our side. Sit
          // this use out and leave the row; the next use revalidates (and a
          // truly dead grant fails then, with an answer).
          if (!(error instanceof GrantChangedError)) {
            console.warn(
              `[mcp] skipped OAuth server ${server.id} this use: ${
                error instanceof Error ? error.name : "unknown error"
              }`,
            );
          }
          onSkipped?.({ id: server.id, name: server.name, signIn: "not-renewed" });
          return null;
        }
      }

      // Composio rows authenticate with the org key from env, read now so a
      // key rotation needs no row rewrite. No key means no Composio on this
      // server, so the row drops out like an unconnected one. Neither does a
      // row whose URL isn't Composio's MCP endpoint: the key goes nowhere else.
      const composioKey = server.composio
        ? process.env.COMPOSIO_API_KEY?.trim()
        : undefined;
      if (server.composio && !composioKey) return null;
      if (server.composio && !isComposioMcpUrl(server.url)) {
        console.warn(
          `[connectors] skipped Composio row ${server.id}: its URL isn't a Composio MCP endpoint`,
        );
        return null;
      }

      const stored = composioKey
        ? server.headers.filter((h) => h.key.toLowerCase() !== "x-api-key")
        : server.headers;

      const headers = (
        await Promise.all(
          stored.map(async (h) => {
            try {
              return {
                key: h.key,
                value: await decryptSecret(h.valueCipher),
              } satisfies McpHeader;
            } catch {
              // A header we can't decrypt is dropped, not fatal — the server
              // may still authenticate on the ones that survived.
              return null;
            }
          }),
        )
      ).filter((h): h is McpHeader => h !== null);
      if (composioKey) headers.push({ key: "x-api-key", value: composioKey });

      return {
        id: server.id,
        ...(server.revision ? { revision: server.revision } : {}),
        ...(server.preset ? { preset: server.preset } : {}),
        name: server.name,
        url: server.url,
        headers,
      } satisfies McpServerConfig;
    }),
  );

  return configs.filter((c): c is NonNullable<typeof c> => c !== null);
}

/** Match an integration name the same way the model's gateway does. */
export function findMcpServer<T extends { name: string }>(
  servers: T[],
  name: string,
): T | undefined {
  const wanted = name.trim().toLowerCase();
  const slug = (value: string) =>
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "");
  return (
    servers.find((s) => s.name.trim().toLowerCase() === wanted) ??
    servers.find((s) => slug(s.name) === slug(name))
  );
}
