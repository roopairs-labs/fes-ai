import { ConvexError, v } from "convex/values";

import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { internalAction, type ActionCtx } from "../_generated/server";
import { curatedToolkit, normalizeToolkitSlug } from "./catalog";
import {
  callbackVerifierEnabled,
  ComposioApiError,
  ComposioNotConfiguredError,
  requireComposioClient,
  type ComposioClient,
} from "./composioApi";
import { currentInstall, type ConnectConfig } from "./rows";
import { accessGateFor } from "../membership/accessGate";
import { action, membershipError } from "../membership/guard";

// Connect and disconnect. Connecting never waits for OAuth inside the action
// (it can outlast the action time limit): it mints a hosted link and returns,
// and the callback in http.ts finishes the job.

export const CALLBACK_PATH = "/composio/oauth/callback";

/** Waits before each retry of a transient cleanup failure. */
export const ORPHAN_CLEANUP_RETRY_DELAYS_MS = [30_000, 2 * 60_000, 10 * 60_000];

/**
 * Delete a provider account a refused sign-in left behind (queued by
 * connectors/rows queueOrphanCleanup, never called from a public route).
 *
 * Right before each try it re-checks that nothing uses the account
 * (rows.orphanStillReferenced: committed on any row, or a live attempt) and
 * skips if something does. A network error, 429 or 5xx is retried after
 * 30s, 2m and 10m; a 404 means it's already gone; anything else is logged
 * and left. Best effort throughout.
 */
export const deleteOrphanedAccount = internalAction({
  args: {
    connectedAccountId: v.string(),
    userId: v.string(),
    retry: v.optional(v.number()),
  },
  handler: async (ctx, { connectedAccountId, userId, retry = 0 }): Promise<null> => {
    const referenced = await ctx.runQuery(internal.connectors.rows.orphanStillReferenced, {
      connectedAccountId,
      userId,
    });
    if (referenced) {
      console.warn(
        `[connectors] kept Composio account ${connectedAccountId}: a connector row still uses it`,
      );
      return null;
    }
    try {
      await requireComposioClient().deleteConnectedAccount(connectedAccountId, false);
      return null;
    } catch (error) {
      const status = error instanceof ComposioApiError ? error.status : undefined;
      if (status === 404) return null;
      const transient =
        !(error instanceof ComposioNotConfiguredError) &&
        (status === undefined || status === 429 || status >= 500);
      const delay = ORPHAN_CLEANUP_RETRY_DELAYS_MS[retry];
      if (transient && delay !== undefined) {
        await ctx.scheduler.runAfter(delay, internal.connectors.flow.deleteOrphanedAccount, {
          connectedAccountId,
          userId,
          retry: retry + 1,
        });
        return null;
      }
      console.warn(
        `[connectors] couldn't delete orphaned Composio account ${connectedAccountId}:`,
        error instanceof Error ? error.message : error,
      );
      return null;
    }
  },
});

async function requireUserId(ctx: ActionCtx): Promise<string> {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) throw new ConvexError("Sign in to manage connectors.");
  return identity.subject;
}

/** Composio errors reach the user as plain words, never as a stack. */
function userFacing(error: unknown): ConvexError<string> {
  if (error instanceof ComposioNotConfiguredError) {
    return new ConvexError(error.message);
  }
  if (error instanceof ComposioApiError) return new ConvexError(error.message);
  if (error instanceof ConvexError) return error;
  return new ConvexError("Couldn't reach Composio. Try again in a moment.");
}

function newAttemptId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Start (or restart) the hosted sign-in for one connector row: reuse its
 * session or create one, then mint a link whose callback carries a fresh
 * attempt id. No-auth toolkits need no link and go live right away.
 */
export async function beginConnect(
  ctx: ActionCtx,
  client: ComposioClient,
  userId: string,
  serverId: Id<"mcpServers">,
): Promise<{ redirectUrl: string | null }> {
  const config: ConnectConfig | null = await ctx.runQuery(
    internal.connectors.rows.connectConfig,
    { serverId, userId },
  );
  if (!config) throw new ConvexError("That connector isn't yours to connect.");

  const siteUrl = process.env.CONVEX_SITE_URL;
  if (!siteUrl) throw new ConvexError("CONVEX_SITE_URL is not configured.");

  // Asked before each Composio request, so a member removed mid-connect
  // doesn't mint a session or a sign-in link. The row writes below re-check
  // the seat again inside their own transactions (connectors/rows.ts).
  const access = accessGateFor(ctx, userId);
  const requireSeat = async () => {
    if (!(await access.allowed())) throw membershipError("NOT_A_MEMBER");
  };

  let sessionId = config.sessionId;
  if (!sessionId) {
    await requireSeat();
    const session = await client.createSession({
      userId,
      toolkit: config.toolkit,
      authConfigId: config.authConfigId,
      tools: config.tools,
    });
    sessionId = session.sessionId;
    await ctx.runMutation(internal.connectors.rows.setSession, {
      serverId,
      sessionId,
      mcpUrl: session.mcpUrl,
    });
  }

  if (config.noAuth) {
    const marked = await ctx.runMutation(internal.connectors.rows.markConnected, {
      serverId,
    });
    if (marked.status === "access-ended") throw membershipError("NOT_A_MEMBER");
    if (marked.status !== "connected") {
      throw new ConvexError("This connector changed while connecting. Try again.");
    }
    return { redirectUrl: null };
  }

  await requireSeat();
  const attemptId = newAttemptId();
  const callback = new URL(CALLBACK_PATH, siteUrl);
  callback.searchParams.set("server", serverId);
  callback.searchParams.set("attempt", attemptId);
  const link = await client.createLink(
    sessionId,
    config.toolkit,
    callback.toString(),
  );
  // If this write is refused (the seat ended after the link was minted), no
  // attempt is stored, so the link can never connect: its callback carries an
  // attempt id that matches nothing and is rejected as a mismatch. Composio
  // expires the unused link on its own; nothing is left pending here.
  await ctx.runMutation(internal.connectors.rows.setAttempt, {
    serverId,
    attempt: {
      id: attemptId,
      connectedAccountId: link.connectedAccountId,
      startedAt: Date.now(),
    },
  });
  return { redirectUrl: link.redirectUrl };
}

/** Settings > Connectors: connect a toolkit by slug. */
export const connect = action({
  args: { toolkit: v.string() },
  handler: async (
    ctx,
    args,
  ): Promise<{ serverId: Id<"mcpServers">; redirectUrl: string | null }> => {
    const userId = await requireUserId(ctx);
    const toolkit = normalizeToolkitSlug(args.toolkit);
    if (!toolkit) throw new ConvexError("Pick a connector first.");
    try {
      const client = requireComposioClient();
      const cached: { name: string } | null = await ctx.runQuery(
        internal.connectors.sync.getCached,
        { slug: toolkit },
      );
      const name =
        cached?.name ??
        curatedToolkit(toolkit)?.name ??
        (await client.getToolkit(toolkit))?.name ??
        toolkit;
      const serverId: Id<"mcpServers"> = await ctx.runMutation(
        internal.connectors.rows.ensureConnectorRow,
        { userId, toolkit, name },
      );
      const { redirectUrl } = await beginConnect(ctx, client, userId, serverId);
      return { serverId, redirectUrl };
    } catch (error) {
      throw userFacing(error);
    }
  },
});

/** Reconnect or resume a row the user already has (Settings or store). */
export const reconnect = action({
  args: { serverId: v.id("mcpServers") },
  handler: async (ctx, args): Promise<{ redirectUrl: string | null }> => {
    const userId = await requireUserId(ctx);
    try {
      return await beginConnect(
        ctx,
        requireComposioClient(),
        userId,
        args.serverId,
      );
    } catch (error) {
      throw userFacing(error);
    }
  },
});

/**
 * The app's /connectors/verify page, where Composio's callback verifier sends
 * the browser after consent. Redeems the session for the signed-in user, so
 * whoever finished someone else's link can't attach their account to that
 * person's connector: Composio fails the connection on a user mismatch.
 */
export const completeVerifiedAuth = action({
  args: { sessionUri: v.string() },
  handler: async (ctx, { sessionUri }): Promise<{ name: string }> => {
    const userId = await requireUserId(ctx);
    if (!callbackVerifierEnabled()) {
      throw new ConvexError("Sign-in verification isn't turned on for connectors.");
    }
    try {
      const client = requireComposioClient();
      const { connectedAccountId, toolkit } = await client.completeAuth(
        sessionUri,
        userId,
      );
      const match = await ctx.runQuery(internal.connectors.rows.findAttemptRow, {
        userId,
        toolkit,
        connectedAccountId,
      });
      if (!match) {
        throw new ConvexError("This sign-in doesn't match a connection you started.");
      }
      // If the seat ended during sign-in, markConnected spends the attempt,
      // queues cleanup of its account and fails the row closed in its own
      // transaction, then says so; this route makes no provider call.
      const marked = await ctx.runMutation(internal.connectors.rows.markConnected, {
        serverId: match.serverId,
        attemptId: match.attemptId,
        connectedAccountId,
      });
      if (marked.status === "access-ended") throw membershipError("NOT_A_MEMBER");
      if (marked.status !== "connected") {
        throw new ConvexError("This sign-in doesn't match a connection you started.");
      }
      return { name: match.name };
    } catch (error) {
      throw userFacing(error);
    }
  },
});

/**
 * Remove a connector: delete the connected account at Composio (optionally
 * revoking the grant at the provider too), then the row. A missing key or an
 * account Composio already forgot doesn't block removing the row.
 */
export const disconnect = action({
  args: { serverId: v.id("mcpServers"), revoke: v.optional(v.boolean()) },
  handler: async (ctx, args): Promise<null> => {
    const userId = await requireUserId(ctx);
    const row: Doc<"mcpServers"> | null = await ctx.runQuery(
      internal.connectors.rows.getRow,
      { serverId: args.serverId },
    );
    if (!row || row.userId !== userId || !row.composio) {
      throw new ConvexError("That connector isn't connected.");
    }
    const accountId =
      currentInstall(row)?.connectedAccountId ?? row.composio.connectedAccountId;
    if (accountId) {
      try {
        await requireComposioClient().deleteConnectedAccount(
          accountId,
          args.revoke === true,
        );
      } catch (error) {
        const gone =
          error instanceof ComposioApiError && error.status === 404;
        if (!gone && !(error instanceof ComposioNotConfiguredError)) {
          throw userFacing(error);
        }
      }
    }
    await ctx.runMutation(internal.connectors.rows.deleteRow, {
      serverId: args.serverId,
    });
    return null;
  },
});
