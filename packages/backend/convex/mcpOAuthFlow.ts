import { Autumn } from "autumn-js";
import { ConvexError, type Infer, v } from "convex/values";

import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  httpAction as publicHttpAction,
  internalMutation,
  type MutationCtx,
} from "./_generated/server";
import { decryptSecret, encryptSecret } from "./inference/crypto";
import { isPaidCustomer } from "./inference/billing";
import { INTEGRATIONS } from "./integrationRegistry/entries";
import {
  answerIsFrom,
  buildAuthorizationUrl,
  codeChallengeS256,
  discoverAndRegister,
  exchangeCode,
  randomToken,
  sameStoredRefreshToken,
  TokenRequestRejectedError,
  TokenRequestUnknownError,
  UNCONFIRMED_ANSWER,
} from "./inference/mcpOAuth";
import { mcpServerRevision } from "./agentKit/binding";
import { queueSignInRevoke } from "./connectors/signInRevoke";
import { siteUrl } from "./site";
import {
  action,
  assertStillAllowed,
  isStillAllowed,
  mutation,
  requireUserId,
} from "./membership/guard";
import { oauthClientFields } from "./validators";
import { refuseWhenTurnedOff } from "./workspaceModules";

// The OAuth side of MCP servers: Dynamic Client Registration, the
// authorization-code + PKCE flow, the redirect callback, and token refresh.
// A sign-in starts in startOAuth, comes back from the provider through
// mcpOAuthCallback, and finishes in finishOAuth.
// The CRUD + the OAuth protocol primitives live elsewhere (mcpServers.ts and
// inference/mcpOAuth.ts respectively); this file is just the Convex functions
// that drive the flow against the `mcpServers` / `mcpOAuthFlows` tables.

const SERVER_GONE = "That server doesn't exist anymore.";

/** Close a server's open sign-ins. Finishing one afterwards stores nothing. */
export async function closeOAuthFlows(ctx: MutationCtx, serverId: Id<"mcpServers">) {
  const open = await ctx.db
    .query("mcpOAuthFlows")
    .withIndex("by_server", (q) => q.eq("serverId", serverId))
    .collect();
  await Promise.all(open.map((row) => ctx.db.delete(row._id)));
}

/** Close one open sign-in. */
export const closeOAuthFlow = internalMutation({
  args: { flowId: v.id("mcpOAuthFlows") },
  handler: async (ctx, { flowId }) => {
    if (await ctx.db.get(flowId)) await ctx.db.delete(flowId);
    return null;
  },
});

/** Open a fresh PKCE flow row that carries the registered client + endpoints.
 *  The server's row keeps the sign-in or headers it has until this sign-in is
 *  finished. `serverUrl` is the address discovery ran against: when the server
 *  has moved since, the sign-in is refused. The owner's seat is checked again,
 *  because discovery takes time. */
export const beginOAuthFlow = internalMutation({
  args: {
    serverId: v.id("mcpServers"),
    serverUrl: v.string(),
    state: v.string(),
    codeVerifier: v.string(),
    redirectUri: v.string(),
    issuer: v.string(),
    returnsIssuer: v.boolean(),
    ...oauthClientFields,
  },
  handler: async (
    ctx,
    { serverId, serverUrl, state, codeVerifier, redirectUri, issuer, returnsIssuer, ...client },
  ) => {
    const server = await ctx.db.get(serverId);
    if (!server) throw new ConvexError(SERVER_GONE);
    await assertStillAllowed(ctx, server.userId);
    if (server.url !== serverUrl) {
      throw new ConvexError(
        "Try connecting again. The server's address changed while the sign-in was starting.",
      );
    }

    // The server answered this time, so an earlier Connect's failure is over.
    if (!server.oauth?.connected) {
      await ctx.db.patch(serverId, { lastError: undefined, updatedAt: Date.now() });
    }

    // Drop any prior in-flight flows for this server before opening a new one.
    await closeOAuthFlows(ctx, serverId);

    await ctx.db.insert("mcpOAuthFlows", {
      userId: server.userId,
      serverId,
      state,
      codeVerifier,
      redirectUri,
      issuer,
      returnsIssuer,
      client,
      createdAt: Date.now(),
    });
    return null;
  },
});

/** The client a sign-in was started with. One opened by the version before this
 *  has it on the server's row. */
const clientOf = (flow: Doc<"mcpOAuthFlows">, server: Doc<"mcpServers"> | null) =>
  flow.client ?? server?.oauth;

/** How long a Connect's sign-in link stays usable. */
export const OAUTH_FLOW_TTL_MS = 60 * 60 * 1000;

/** Look up an in-flight flow (and its server) by the OAuth `state` param. A
 *  flow older than OAUTH_FLOW_TTL_MS is deleted and treated as missing, so a
 *  leaked `state` doesn't stay usable. A mutation for that delete. */
export const getFlowAndServer = internalMutation({
  args: { state: v.string() },
  handler: async (
    ctx,
    { state },
  ): Promise<{
    flow: Doc<"mcpOAuthFlows">;
    server: Doc<"mcpServers">;
  } | null> => {
    const flow = await ctx.db
      .query("mcpOAuthFlows")
      .withIndex("by_state", (q) => q.eq("state", state))
      .unique();
    if (!flow) return null;
    if (Date.now() - flow.createdAt > OAUTH_FLOW_TTL_MS) {
      await ctx.db.delete(flow._id);
      return null;
    }
    const server = await ctx.db.get(flow.serverId);
    if (!server) return null;
    return { flow, server };
  },
});

const issuedValidator = v.object({
  userId: v.string(),
  url: v.string(),
  clientId: v.string(),
  clientSecretCipher: v.optional(v.string()),
  tokenEndpoint: v.string(),
});

/** Has the app revoke tokens that can't be saved because the connection, or its
 *  owner's access, has ended. Not when they have since signed in again with the
 *  same client: some apps end all of a client's sign-ins when one is revoked. */
async function revokeIfEnded(
  ctx: MutationCtx,
  server: Doc<"mcpServers"> | null,
  { userId, url, ...client }: Infer<typeof issuedValidator>,
  tokens: { accessTokenCipher: string; refreshTokenCipher?: string },
) {
  if (await isStillAllowed(ctx, userId)) {
    if (server) return;
    const others = await ctx.db
      .query("mcpServers")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect();
    const signedInAgain = others.some(
      ({ oauth }) =>
        oauth?.connected &&
        oauth.clientId === client.clientId &&
        oauth.tokenEndpoint === client.tokenEndpoint,
    );
    if (signedInAgain) return;
  }
  await queueSignInRevoke(ctx, { url, oauth: { ...client, ...tokens } });
}

/**
 * Store the freshly exchanged tokens on the server and close the flow. Only
 * while the flow is still open for this server (a newer Connect deletes it)
 * and the server's owner is still seated; otherwise nothing is stored, the
 * flow is closed, and the answer says why. When the connection has ended, the
 * app is asked to revoke the tokens.
 */
export const completeOAuth = internalMutation({
  args: {
    flowId: v.id("mcpOAuthFlows"),
    serverId: v.id("mcpServers"),
    accessTokenCipher: v.string(),
    refreshTokenCipher: v.optional(v.string()),
    expiresAt: v.optional(v.number()),
    /** Whom and what the tokens were issued to, for when the row is gone. */
    issued: v.optional(issuedValidator),
  },
  returns: v.union(v.literal("stored"), v.literal("stale"), v.literal("access")),
  handler: async (
    ctx,
    { flowId, serverId, accessTokenCipher, refreshTokenCipher, expiresAt, issued },
  ) => {
    const server = await ctx.db.get(serverId);
    const flow = await ctx.db.get(flowId);
    const client = flow && clientOf(flow, server);
    if (issued) await revokeIfEnded(ctx, server, issued, { accessTokenCipher, refreshTokenCipher });
    if (!flow || flow.serverId !== serverId || !server || !client) {
      if (flow) await ctx.db.delete(flowId);
      return "stale" as const;
    }
    if (!(await isStillAllowed(ctx, server.userId))) {
      await ctx.db.delete(flowId);
      return "access" as const;
    }
    await ctx.db.patch(serverId, {
      authMode: "oauth",
      oauth: {
        ...client,
        accessTokenCipher,
        refreshTokenCipher,
        expiresAt,
        connected: true,
      },
      lastConnectedAt: Date.now(),
      lastError: undefined,
      // A fresh grant is exactly what the "sign-in expired" banner was
      // asking for; retire it in the same write.
      authExpiredAt: undefined,
      // A new grant may be a different account: void agent approvals
      // bound to the old one (agentKit/binding.ts).
      authRevision: Date.now(),
      updatedAt: Date.now(),
    });
    await ctx.db.delete(flowId);
    return "stored" as const;
  },
});

/**
 * Replace just the tokens after a silent refresh (the stream, a data binding
 * or a connection test), with compare-and-set: only while the row still
 * holds the grant that was refreshed and its owner is still seated.
 *
 * `expectedRefreshTokenCipher` is the stored refresh token cipher the
 * refresh started from. The write goes ahead while the row's refresh token
 * is still that same token (sameStoredRefreshToken compares plaintext,
 * because every write re-encrypts with a fresh IV). So when two refreshes
 * overlap and one comes back without a new refresh token (it re-saves the
 * old one), the other, which did rotate, still saves over it in either
 * order, and the rotated token is never lost; once the rotated token is
 * stored, a later save from the old token is stale. A reconnect or a
 * disconnect changes the token, so a late refresh never overwrites them.
 * `expectedServerRevision` is the row's config revision (mcpServerRevision)
 * the refresh resolved, and it must still match too: it folds in
 * authRevision, which every reconnect and disconnect bumps, so a reconnect
 * that happens to return the same refresh token value is still a new grant
 * that an old refresh never overwrites.
 * When the token or the revision changed, or the owner's seat has ended,
 * nothing is written and the answer is "stale": the caller drops the new
 * tokens and sits that use out. A call without both expected values (an
 * older caller) is always stale.
 */
export const updateOAuthTokens = internalMutation({
  args: {
    serverId: v.id("mcpServers"),
    accessTokenCipher: v.string(),
    refreshTokenCipher: v.optional(v.string()),
    expiresAt: v.optional(v.number()),
    expectedRefreshTokenCipher: v.optional(v.string()),
    expectedServerRevision: v.optional(v.string()),
  },
  returns: v.union(v.literal("updated"), v.literal("stale")),
  handler: async (
    ctx,
    {
      serverId,
      accessTokenCipher,
      refreshTokenCipher,
      expiresAt,
      expectedRefreshTokenCipher,
      expectedServerRevision,
    },
  ) => {
    const server = await ctx.db.get(serverId);
    if (!server?.oauth) return "stale" as const;
    if (
      !expectedServerRevision ||
      (await mcpServerRevision(server)) !== expectedServerRevision
    ) {
      return "stale" as const;
    }
    if (
      !(await sameStoredRefreshToken(
        server.oauth.refreshTokenCipher,
        expectedRefreshTokenCipher,
      ))
    ) {
      return "stale" as const;
    }
    if (!(await isStillAllowed(ctx, server.userId))) return "stale" as const;
    await ctx.db.patch(serverId, {
      oauth: {
        ...server.oauth,
        accessTokenCipher,
        refreshTokenCipher: refreshTokenCipher ?? server.oauth.refreshTokenCipher,
        expiresAt,
        connected: true,
      },
      // A silent refresh that worked means the grant is healthy again.
      authExpiredAt: undefined,
      updatedAt: Date.now(),
    });
    return "updated" as const;
  },
});

/**
 * Kick off the OAuth flow for a server: discover its authorization server,
 * register a client via DCR, and return the consent URL for the client to open.
 * Paid-only. The browser opens the URL; the provider redirects to the callback,
 * and finishOAuth does the rest.
 */
export const startOAuth = action({
  args: { id: v.id("mcpServers") },
  handler: async (ctx, { id }): Promise<{ authorizationUrl: string }> => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new ConvexError("Not authenticated");
    const customerId = identity.subject;
    await refuseWhenTurnedOff(ctx, customerId, "integrations");

    const autumnSecretKey = process.env.AUTUMN_SECRET_KEY;
    if (autumnSecretKey) {
      const autumn = new Autumn({ secretKey: autumnSecretKey });
      if (!(await isPaidCustomer({ autumn, customerId }))) {
        throw new ConvexError("MCP servers are a paid feature.");
      }
    }

    const server = await ctx.runQuery(internal.mcpServers.getServerInternal, {
      id,
    });
    if (!server || server.userId !== customerId) {
      throw new ConvexError(SERVER_GONE);
    }

    const siteUrl = process.env.CONVEX_SITE_URL;
    if (!siteUrl) throw new Error("CONVEX_SITE_URL is not configured.");
    const redirectUri = `${siteUrl}/mcp/oauth/callback`;

    const card = INTEGRATIONS.find(
      (app) => app.status === "live" && app.connect.kind === "oauth" && app.connect.url === server.url,
    );
    const { meta, client } = await discoverAndRegister({
      mcpUrl: server.url,
      redirectUri,
      ownUrl: server.integrationId === undefined,
      appName: card?.name,
    }).catch(async (error: unknown) => {
      // The pop-up with the reason is gone in seconds. The row keeps it.
      await ctx.runMutation(internal.mcpServers.recordConnectionResult, {
        id,
        ok: false,
        error: error instanceof ConvexError ? String(error.data) : undefined,
        at: Date.now(),
        expectedServerRevision: await mcpServerRevision(server),
      });
      throw error;
    });
    // Ask for what registration actually granted, not what discovery advertised.
    const scope = client.scope;

    const codeVerifier = randomToken(48);
    const codeChallenge = await codeChallengeS256(codeVerifier);
    const state = randomToken(32);
    const clientSecretCipher = client.clientSecret
      ? await encryptSecret(client.clientSecret)
      : undefined;

    await ctx.runMutation(internal.mcpOAuthFlow.beginOAuthFlow, {
      serverId: id,
      serverUrl: server.url,
      state,
      codeVerifier,
      redirectUri,
      issuer: meta.issuer,
      returnsIssuer: meta.returnsIssuer,
      clientId: client.clientId,
      clientSecretCipher,
      authorizationEndpoint: meta.authorizationEndpoint,
      tokenEndpoint: meta.tokenEndpoint,
      registrationEndpoint: meta.registrationEndpoint,
      scope,
      resource: meta.resource,
    });

    return {
      authorizationUrl: buildAuthorizationUrl({
        authorizationEndpoint: meta.authorizationEndpoint,
        clientId: client.clientId,
        redirectUri,
        scope,
        state,
        codeChallenge,
        resource: meta.resource,
      }),
    };
  },
});

const LINK_EXPIRED = "This sign-in link has expired. Try connecting again.";
const UNFINISHED = "Try connecting again. The server didn't finish this sign-in.";
const turnedDown = (code: string) =>
  `Try connecting again. The server turned this sign-in down (${code}).`;

/** A failed code exchange, in words for the person who started the sign-in. */
export function exchangeFailure(error: unknown): unknown {
  if (error instanceof TokenRequestRejectedError) return new ConvexError(turnedDown(error.error));
  if (error instanceof TokenRequestUnknownError) return new ConvexError(UNFINISHED);
  return error;
}

/** Why a provider sent somebody back without a code, in words for that person. */
export function noCodeReason(answer: URLSearchParams): string {
  const refused = answer.get("error");
  if (!refused) return UNFINISHED;
  const reason =
    refused === "access_denied"
      ? "The sign-in was declined, so nothing was connected."
      : turnedDown(refused);
  return answer.get("error_description") || reason;
}

/**
 * The last step of a sign-in, called by the app's /connectors/verify page with
 * what the provider sent back: exchange the code for tokens and store them
 * encrypted. Only the person who started the sign-in can finish it. For
 * anyone else it closes, before the code is used.
 */
export const finishOAuth = action({
  args: { state: v.string(), code: v.string(), iss: v.array(v.string()) },
  handler: async (ctx, { state, code, iss }): Promise<{ name: string }> => {
    const userId = await requireUserId(ctx);
    const found = await ctx.runMutation(internal.mcpOAuthFlow.getFlowAndServer, {
      state,
    });
    if (!found) throw new ConvexError(LINK_EXPIRED);
    const { flow, server } = found;
    if (flow.userId !== userId) {
      await ctx.runMutation(internal.mcpOAuthFlow.closeOAuthFlow, { flowId: flow._id });
      throw new ConvexError("Someone else started this sign-in, so nothing was connected.");
    }
    // The page takes these values from its own address, so what the callback
    // checked is checked here as well.
    if (!answerIsFrom(flow, new URLSearchParams(iss.map((name) => ["iss", name])))) {
      await ctx.runMutation(internal.mcpOAuthFlow.closeOAuthFlow, { flowId: flow._id });
      throw new ConvexError(UNCONFIRMED_ANSWER);
    }
    const client = clientOf(flow, server);
    if (!client) throw new ConvexError(LINK_EXPIRED);

    const clientSecret = client.clientSecretCipher
      ? await decryptSecret(client.clientSecretCipher)
      : undefined;
    const tokens = await exchangeCode({
      tokenEndpoint: client.tokenEndpoint,
      clientId: client.clientId,
      clientSecret,
      code,
      codeVerifier: flow.codeVerifier,
      redirectUri: flow.redirectUri,
      resource: client.resource,
    }).catch((error: unknown) => {
      throw exchangeFailure(error);
    });
    const stored = await ctx.runMutation(internal.mcpOAuthFlow.completeOAuth, {
      flowId: flow._id,
      serverId: server._id,
      accessTokenCipher: await encryptSecret(tokens.accessToken),
      refreshTokenCipher: tokens.refreshToken
        ? await encryptSecret(tokens.refreshToken)
        : undefined,
      expiresAt: tokens.expiresAt,
      issued: {
        userId,
        url: server.url,
        clientId: client.clientId,
        clientSecretCipher: client.clientSecretCipher,
        tokenEndpoint: client.tokenEndpoint,
      },
    });
    if (stored === "access") throw new ConvexError("Your FES AI access has ended.");
    if (stored === "stale") throw new ConvexError(LINK_EXPIRED);
    return { name: server.name };
  },
});

/** Drop the stored grant so the server is "disconnected" (keeps the client). */
export const disconnectOAuth = mutation({
  args: { id: v.id("mcpServers") },
  handler: async (ctx, { id }) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new ConvexError("Not authenticated");
    const server = await ctx.db.get(id);
    if (!server || server.userId !== identity.subject) {
      throw new ConvexError(SERVER_GONE);
    }
    await closeOAuthFlows(ctx, id);
    if (server.oauth) {
      await ctx.db.patch(id, {
        oauth: {
          ...server.oauth,
          accessTokenCipher: undefined,
          refreshTokenCipher: undefined,
          expiresAt: undefined,
          connected: false,
        },
        authRevision: Date.now(),
        updatedAt: Date.now(),
      });
    }
    return null;
  },
});

/** Escape text for safe interpolation into HTML markup. */
function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Shared by the MCP OAuth callback below and the Composio connect callback
 * (connectors/http.ts composioCallback) — both popups speak the same
 * `mcp-oauth` postMessage dialect to the app. */
export function callbackHtml(payload: {
  ok: boolean;
  error?: string;
  name?: string;
}) {
  // payload carries provider/user-controlled strings (server name,
  // error_description). Serialize for the inline <script> so the data can't
  // terminate the tag (`</script>`) or break the line, then HTML-escape every
  // value we drop into markup.
  const message = JSON.stringify({ type: "mcp-oauth", ...payload }).replace(
    /[<\u2028\u2029]/g,
    (ch) => "\\u" + ch.charCodeAt(0).toString(16).padStart(4, "0"),
  );
  const heading = escapeHtml(
    payload.ok
      ? `Connected${payload.name ? ` to ${payload.name}` : ""}!`
      : "Couldn't connect",
  );
  const detail = escapeHtml(
    payload.ok
      ? "You can close this window and head back to FES AI."
      : (payload.error ?? "Something went wrong."),
  );
  // When opened in a popup, post the result to the opener and close. When the
  // popup was blocked and this is a full-tab redirect (no opener), send the user
  // back to the Integrations page.
  const returnUrl = JSON.stringify(`${siteUrl()}/integrations`);
  // The result goes only to the app's own origin, never to whatever page
  // opened this window.
  const appOrigin = JSON.stringify(new URL(siteUrl()).origin);
  const delay = payload.ok ? 500 : 2500;
  return `<!doctype html><html><head><meta charset="utf-8"><title>${heading}</title><style>body{font-family:ui-sans-serif,system-ui,sans-serif;display:flex;min-height:100vh;margin:0;align-items:center;justify-content:center;background:#0b0b0b;color:#eee}main{text-align:center;max-width:24rem;padding:2rem}h1{font-size:1.1rem;margin:0 0 .5rem}p{font-size:.9rem;color:#aaa;margin:0}</style></head><body><main><h1>${heading}</h1><p>${detail}</p></main><script>(function(){var url=${returnUrl};try{if(window.opener){window.opener.postMessage(${message},${appOrigin});setTimeout(function(){window.close();},${delay});return;}}catch(e){}if(url){setTimeout(function(){window.location.href=url;},${delay});}})();</script></body></html>`;
}

/**
 * Answer a provider's redirect by sending the browser on to the app's
 * /connectors/verify page, which finishes the sign-in as whoever is signed in
 * there. The values go after the `#`: browsers don't send that part to any
 * server, so the code stays out of request logs.
 */
export function finishInApp({
  iss,
  ...values
}: {
  flow: "server" | "scan";
  state: string;
  code: string;
  iss: string[];
}) {
  const passedOn = new URLSearchParams(values);
  for (const name of iss) passedOn.append("iss", name);
  return new Response(null, {
    status: 302,
    headers: { Location: `${siteUrl()}/connectors/verify#${passedOn}` },
  });
}

/**
 * OAuth redirect target. The provider sends the user here with `?code&state`.
 * Nothing in the answer is used or shown before it is known to come from the
 * server the person was sent to. The request doesn't say who is signed in to
 * FES AI, so nothing is stored here: the app's page takes over and calls
 * finishOAuth.
 */
export const mcpOAuthCallback = publicHttpAction(async (ctx, request) => {
  const answer = new URL(request.url).searchParams;
  const state = answer.get("state");
  const code = answer.get("code");
  const refused = answer.get("error");

  const fail = (error: string) =>
    new Response(callbackHtml({ ok: false, error }), {
      status: 200,
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });

  const found = state
    ? await ctx.runMutation(internal.mcpOAuthFlow.getFlowAndServer, { state })
    : null;
  if (!found) return fail(LINK_EXPIRED);
  const { flow } = found;
  if (!answerIsFrom(flow, answer)) {
    await ctx.runMutation(internal.mcpOAuthFlow.closeOAuthFlow, { flowId: flow._id });
    return fail(UNCONFIRMED_ANSWER);
  }
  if (refused || !code) return fail(noCodeReason(answer));
  return finishInApp({ flow: "server", state: flow.state, code, iss: answer.getAll("iss") });
});
