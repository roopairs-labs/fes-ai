import { ConvexError, v } from "convex/values";

import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import {
  httpAction as publicHttpAction,
  internalMutation,
  internalQuery,
} from "./_generated/server";
import { connectedAppOauthClientFor } from "./connectedApps/config";
import { decryptSecret, encryptSecret } from "./inference/crypto";
import {
  answerIsFrom,
  buildAuthorizationUrl,
  codeChallengeS256,
  discoverAndRegister,
  exchangeCode,
  randomToken,
  UNCONFIRMED_ANSWER,
} from "./inference/mcpOAuth";
import { assertSafeFetchUrl } from "./inference/urlSafety";
import {
  action,
  assertStillAllowed,
  isStillAllowed,
  query,
  requireUserId,
} from "./membership/guard";
import { exchangeFailure, finishInApp, noCodeReason } from "./mcpOAuthFlow";

// Scan-scoped OAuth for the console's New Integration form. Registering an
// OAuth-protected MCP server still requires listing its tools, so the
// developer signs in once through the standard MCP flow (discovery + DCR +
// PKCE, same primitives as mcpOAuthFlow.ts). A sign-in starts in
// startScanOAuth, comes back from the provider through
// integrationScanCallback, and finishes in finishScanSignIn. The resulting
// grant lives on a short-lived `integrationScanFlows` row — encrypted, only
// ever used by integrations.scanTools, and never attached to the integration
// itself.

const MAX_URL_LENGTH = 2048;
const FLOW_TTL_MS = 60 * 60 * 1000;

/** A sign-in finishes once, within the hour it was started. */
function isOpen(flow: Doc<"integrationScanFlows">): boolean {
  return flow.status === "pending" && Date.now() - flow.createdAt <= FLOW_TTL_MS;
}

function normalizeUrl(raw: string): string {
  const url = raw.trim();
  if (!url) throw new Error("Give the MCP server a URL.");
  if (url.length > MAX_URL_LENGTH) throw new Error("That URL is too long.");
  assertSafeFetchUrl(url);
  return url;
}

/** Open a fresh flow, sweeping the caller's previous scan flows first. */
export const beginScanFlow = internalMutation({
  args: {
    userId: v.string(),
    url: v.string(),
    state: v.string(),
    codeVerifier: v.string(),
    redirectUri: v.string(),
    issuer: v.string(),
    returnsIssuer: v.boolean(),
    clientId: v.string(),
    clientSecretCipher: v.optional(v.string()),
    tokenEndpoint: v.string(),
    resource: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await assertStillAllowed(ctx, args.userId);
    // One live scan per user: old flows (and their tokens) go away the moment
    // a new one starts, which doubles as garbage collection.
    const stale = await ctx.db
      .query("integrationScanFlows")
      .withIndex("by_user", (q) => q.eq("userId", args.userId))
      .take(50);
    await Promise.all(stale.map((row) => ctx.db.delete(row._id)));

    const flowId = await ctx.db.insert("integrationScanFlows", {
      ...args,
      status: "pending",
      createdAt: Date.now(),
    });
    await ctx.scheduler.runAfter(FLOW_TTL_MS, internal.integrationScan.expireScanFlow, { flowId });
    return flowId;
  },
});

/** A scan's sign-in and its token go after an hour, used or not. */
export const expireScanFlow = internalMutation({
  args: { flowId: v.id("integrationScanFlows") },
  handler: async (ctx, { flowId }) => {
    if (await ctx.db.get(flowId)) await ctx.db.delete(flowId);
    return null;
  },
});

/** Look up an in-flight flow by the OAuth `state` param (callback path). */
export const getFlowByState = internalQuery({
  args: { state: v.string() },
  handler: async (ctx, { state }): Promise<Doc<"integrationScanFlows"> | null> => {
    return await ctx.db
      .query("integrationScanFlows")
      .withIndex("by_state", (q) => q.eq("state", state))
      .unique();
  },
});

/** Full flow row for the scan action (includes the token cipher). */
export const getFlowInternal = internalQuery({
  args: { id: v.id("integrationScanFlows") },
  handler: async (ctx, { id }): Promise<Doc<"integrationScanFlows"> | null> => {
    const flow = await ctx.db.get(id);
    return flow && Date.now() - flow.createdAt <= FLOW_TTL_MS ? flow : null;
  },
});

/** Store the exchanged token and mark the flow ready to scan with. Checked
 *  again here because the token exchange takes time. */
export const completeScanFlow = internalMutation({
  args: {
    flowId: v.id("integrationScanFlows"),
    accessTokenCipher: v.string(),
  },
  returns: v.union(v.literal("stored"), v.literal("stale"), v.literal("access")),
  handler: async (ctx, { flowId, accessTokenCipher }) => {
    const flow = await ctx.db.get(flowId);
    if (!flow || !isOpen(flow)) return "stale" as const;
    if (!(await isStillAllowed(ctx, flow.userId))) {
      await ctx.db.delete(flowId);
      return "access" as const;
    }
    await ctx.db.patch(flowId, {
      status: "connected",
      accessTokenCipher,
      error: undefined,
    });
    return "stored" as const;
  },
});

export const failScanFlow = internalMutation({
  args: {
    flowId: v.id("integrationScanFlows"),
    error: v.string(),
  },
  handler: async (ctx, { flowId, error }) => {
    const flow = await ctx.db.get(flowId);
    if (flow && isOpen(flow)) await ctx.db.patch(flowId, { status: "failed", error });
    return null;
  },
});

/**
 * What the console subscribes to while the popup is open: just the status
 * (and the failure reason) — never the token.
 */
export const getScanFlow = query({
  args: { id: v.id("integrationScanFlows") },
  handler: async (ctx, { id }) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) return null;
    const flow = await ctx.db.get(id);
    if (!flow || flow.userId !== identity.subject) return null;
    return { status: flow.status, error: flow.error };
  },
});

/**
 * Kick off the sign-in for a scan: discover the server's authorization
 * server, register a client via DCR, and hand back the consent URL for the
 * console to open in a popup. The provider redirects to the callback, and
 * finishScanSignIn does the rest.
 */
export const startScanOAuth = action({
  args: { url: v.string() },
  handler: async (
    ctx,
    args,
  ): Promise<{ flowId: string; authorizationUrl: string }> => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new ConvexError("Not authenticated");
    const url = normalizeUrl(args.url);
    if (connectedAppOauthClientFor(url).kind !== "unconfigured") {
      throw new ConvexError(
        "OAuth tool scanning isn't set up for this app. Add its tools manually or import a tool list.",
      );
    }

    const siteUrl = process.env.CONVEX_SITE_URL;
    if (!siteUrl) throw new Error("CONVEX_SITE_URL is not configured.");
    const redirectUri = `${siteUrl}/mcp/oauth/scan-callback`;

    const { meta, client } = await discoverAndRegister({
      mcpUrl: url,
      redirectUri,
    });
    // Ask for what registration actually granted, not what discovery advertised.
    const scope = client.scope;

    const codeVerifier = randomToken(48);
    const codeChallenge = await codeChallengeS256(codeVerifier);
    const state = randomToken(32);
    const clientSecretCipher = client.clientSecret
      ? await encryptSecret(client.clientSecret)
      : undefined;

    const flowId = await ctx.runMutation(
      internal.integrationScan.beginScanFlow,
      {
        userId: identity.subject,
        url,
        state,
        codeVerifier,
        redirectUri,
        issuer: meta.issuer,
        returnsIssuer: meta.returnsIssuer,
        clientId: client.clientId,
        clientSecretCipher,
        tokenEndpoint: meta.tokenEndpoint,
        resource: meta.resource,
      },
    );

    return {
      flowId,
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

/** Why a sign-in couldn't finish, in words for the person signing in. */
function failureReason(error: unknown): string {
  const failure = exchangeFailure(error);
  if (failure instanceof ConvexError && typeof failure.data === "string") return failure.data;
  console.error("A tool scan's sign-in couldn't finish:", error);
  return "Try connecting again. Something went wrong while finishing this sign-in.";
}

/**
 * The last step of a scan's sign-in, called by the app's /connectors/verify
 * page with what the provider sent back: exchange the code for a token and
 * store it encrypted. Only the person who started the scan can finish it. For
 * anyone else it closes, before the code is used. The console is subscribed to
 * the flow row, so a sign-in that closes leaves its reason there.
 */
export const finishScanSignIn = action({
  args: { state: v.string(), code: v.string(), iss: v.array(v.string()) },
  handler: async (ctx, { state, code, iss }): Promise<{ name: string }> => {
    const userId = await requireUserId(ctx);
    const flow = await ctx.runQuery(internal.integrationScan.getFlowByState, { state });
    if (!flow || !isOpen(flow)) throw new ConvexError(LINK_EXPIRED);
    const close = (error: string) =>
      ctx.runMutation(internal.integrationScan.failScanFlow, { flowId: flow._id, error });

    if (flow.userId !== userId) {
      await close(
        "Nothing was connected. This sign-in came back to a different FES AI account. Check who's signed in to FES AI in this browser, then connect again.",
      );
      throw new ConvexError("Someone else started this sign-in, so nothing was connected.");
    }
    // The page takes these values from its own address, so what the callback
    // checked is checked here as well.
    if (!answerIsFrom(flow, new URLSearchParams(iss.map((name) => ["iss", name])))) {
      await close(UNCONFIRMED_ANSWER);
      throw new ConvexError(UNCONFIRMED_ANSWER);
    }

    let stored: "stored" | "stale" | "access";
    try {
      const clientSecret = flow.clientSecretCipher
        ? await decryptSecret(flow.clientSecretCipher)
        : undefined;
      const tokens = await exchangeCode({
        tokenEndpoint: flow.tokenEndpoint,
        clientId: flow.clientId,
        clientSecret,
        code,
        codeVerifier: flow.codeVerifier,
        redirectUri: flow.redirectUri,
        resource: flow.resource,
      });
      stored = await ctx.runMutation(internal.integrationScan.completeScanFlow, {
        flowId: flow._id,
        accessTokenCipher: await encryptSecret(tokens.accessToken),
      });
    } catch (error) {
      const reason = failureReason(error);
      await close(reason);
      throw new ConvexError(reason);
    }
    if (stored === "access") throw new ConvexError("Your FES AI access has ended.");
    if (stored === "stale") throw new ConvexError(LINK_EXPIRED);
    return { name: new URL(flow.url).host };
  },
});

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** A tiny page that says why a sign-in stopped, then closes its window. */
function stopped(reason: string) {
  const page = `<!doctype html><html><head><meta charset="utf-8"><title>Couldn't connect</title><style>body{font-family:ui-sans-serif,system-ui,sans-serif;display:flex;min-height:100vh;margin:0;align-items:center;justify-content:center;background:#0b0b0b;color:#eee}main{text-align:center;max-width:24rem;padding:2rem}h1{font-size:1.1rem;margin:0 0 .5rem}p{font-size:.9rem;color:#aaa;margin:0}</style></head><body><main><h1>Couldn't connect</h1><p>${escapeHtml(reason)}</p></main><script>setTimeout(function(){try{window.close();}catch(e){}},2500);</script></body></html>`;
  return new Response(page, {
    status: 200,
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

/**
 * OAuth redirect target for scan flows. Nothing in the answer is used or shown
 * before it is known to come from the server the person was sent to. The
 * request doesn't say who is signed in to FES AI, so no token is stored here:
 * the app's page takes over and calls finishScanSignIn. A sign-in that stops
 * here for a reason we know is marked failed, so the console can say it too.
 */
export const integrationScanCallback = publicHttpAction(async (ctx, request) => {
  const answer = new URL(request.url).searchParams;
  const state = answer.get("state");
  const code = answer.get("code");
  const refused = answer.get("error");

  const flow = state
    ? await ctx.runQuery(internal.integrationScan.getFlowByState, { state })
    : null;
  if (!flow || !isOpen(flow)) return stopped(LINK_EXPIRED);
  const close = async (error: string) => {
    await ctx.runMutation(internal.integrationScan.failScanFlow, { flowId: flow._id, error });
    return stopped(error);
  };
  if (!answerIsFrom(flow, answer)) return await close(UNCONFIRMED_ANSWER);
  if (refused || !code) return await close(noCodeReason(answer));
  return finishInApp({ flow: "scan", state: flow.state, code, iss: answer.getAll("iss") });
});
