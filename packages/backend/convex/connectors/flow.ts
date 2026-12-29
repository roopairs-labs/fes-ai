import { ConvexError, v } from "convex/values";

import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { internalAction, type ActionCtx } from "../_generated/server";
import { hasCapabilityAccess } from "../billing/entitlements";
import { withSmallestAccess } from "./authConfigs";
import { curatedToolkit, normalizeToolkitSlug } from "./catalog";
import {
  callbackVerifierEnabled,
  ComposioApiError,
  ComposioNotConfiguredError,
  requireComposioClient,
  type ComposioClient,
} from "./composioApi";
import { isOffered } from "./offered";
import { isTransient, SIGN_IN_NOT_FINISHED, SIGN_IN_OVER, userFacing } from "./errors";
import { takeOrRefuse } from "./quota";
import { type CleanupItem, type ConnectConfig, type PinConfig } from "./rows";
import { accessGateFor } from "../membership/accessGate";
import { SERVER_LIMIT_MESSAGE } from "../mcpServers";
import { action, membershipError } from "../membership/guard";
import { refuseWhenTurnedOff } from "../workspaceModules";

// Connect and disconnect. Connecting never waits for OAuth inside the action
// (it can outlast the action time limit): it mints a hosted link and returns,
// and the callback in http.ts finishes the job.

export const CALLBACK_PATH = "/composio/oauth/callback";

/** Waits before each retry of a transient cleanup failure. */

/** Waits before each retry of a transient pinning failure. */
export const PIN_RETRY_DELAYS_MS = [10_000, 60_000, 5 * 60_000];

const CONNECT_REFUSED = "This connection can't be set up right now. Ask your workspace admin for help.";
const CONNECT_PAID_ONLY = "Connected apps are available on paid plans.";

/**
 * Give a connected row an execution session pinned to its committed account
 * (queued by rows.markConnected and rows.queueUnpinnedForUser, never called
 * from a public route).
 *
 * Creates a new session with `connected_accounts: { <toolkit>: [account] }`
 * (see composioApi.sessionBody for the docs), then records it with
 * rows.setPinnedSession, which compares and sets: only while the row is
 * still connected on that account, unpinned, and its owner still holds a
 * seat. A session that lost that race is queued for deletion; so is the
 * session the pin replaced, so its MCP URL stops working. A new session
 * rather than PATCH /tool_router/session/{id} with `connected_accounts`:
 * first connects and pre-session rows have no session to patch, and a fresh
 * one leaves the row's current session untouched if the write is refused.
 *
 * Transient failures (network, 408, 409, 429, 5xx) retry after 10s, 1m and
 * 5m, then wait for the next Settings visit to re-queue. Any other Composio
 * refusal puts the row in "needs_reconnect".
 */
export const pinSession = internalAction({
  args: {
    serverId: v.id("mcpServers"),
    connectedAccountId: v.string(),
    retry: v.optional(v.number()),
  },
  handler: async (ctx, { serverId, connectedAccountId, retry = 0 }): Promise<null> => {
    const config: PinConfig | null = await ctx.runQuery(internal.connectors.rows.pinConfig, {
      serverId,
      connectedAccountId,
    });
    if (!config) return null;
    if (!(await accessGateFor(ctx, config.userId).allowed())) return null;
    let client: ComposioClient;
    let session: { sessionId: string; mcpUrl: string };
    try {
      client = requireComposioClient();
      session = await client.createSession({
        userId: config.userId,
        toolkit: config.toolkit,
        authConfigId: config.authConfigId,
        tools: config.tools,
        connectedAccountId,
      });
    } catch (error) {
      const delay = PIN_RETRY_DELAYS_MS[retry];
      if (isTransient(error) && delay !== undefined) {
        await ctx.scheduler.runAfter(delay, internal.connectors.flow.pinSession, {
          serverId,
          connectedAccountId,
          retry: retry + 1,
        });
        return null;
      }
      // A refused pin, or one that ran out of retries, leaves the row
      // recoverable: "Needs reconnect" with a Reconnect button in Settings.
      if (!(error instanceof ComposioNotConfiguredError)) {
        await ctx.runMutation(internal.connectors.rows.markPinFailed, {
          serverId,
          connectedAccountId,
          error: isTransient(error)
            ? "Setup didn't finish. Reconnect to keep using it."
            : "This connection couldn't be set up. Reconnect to keep using it.",
        });
      }
      console.warn(
        `[connectors] couldn't pin a session for ${serverId}:`,
        error instanceof Error ? error.message : error,
      );
      return null;
    }
    // Queues deletion of the replaced session, or of this one if the write
    // is refused, in its own transaction.
    await ctx.runMutation(internal.connectors.rows.setPinnedSession, {
      serverId,
      connectedAccountId,
      sessionId: session.sessionId,
      mcpUrl: session.mcpUrl,
      userId: config.userId,
    });
    return null;
  },
});

/**
 * Ask Composio who signed in, so Settings can say which account a connection
 * uses (queued by rows.markConnected and rows.queueUnpinnedForUser, never
 * called from a public route). It asks about all of them at once, so a slow
 * Composio holds one background job for one request's time limit. The
 * connections work the same without a name: a failed ask is only logged, and
 * the next Settings visit asks again.
 */
export const nameAccounts = internalAction({
  args: {
    userId: v.string(),
    accounts: v.array(v.object({ serverId: v.id("mcpServers"), connectedAccountId: v.string() })),
  },
  handler: async (ctx, { userId, accounts }): Promise<null> => {
    if (!(await accessGateFor(ctx, userId).allowed())) return null;
    await Promise.all(
      accounts.map(async ({ serverId, connectedAccountId }) => {
        try {
          const account = await requireComposioClient().getConnectedAccount(connectedAccountId);
          await ctx.runMutation(internal.connectors.rows.setAccountName, {
            serverId,
            connectedAccountId,
            accountName: account.displayName ?? null,
          });
        } catch (error) {
          console.warn(
            `[connectors] couldn't read the account name for ${serverId}:`,
            error instanceof Error ? error.message : error,
          );
        }
      }),
    );
    return null;
  },
});

/**
 * Kept only for runs the previous code scheduled before this deploy
 * (refused sign-ins and their retries): each one now just puts its account
 * on the durable cleanup queue (`composioCleanup`), which re-checks that
 * nothing uses it right before deleting. New code never schedules this.
 * Remove once no scheduled run of it can be pending (a day after deploy).
 */
export const deleteOrphanedAccount = internalAction({
  args: {
    connectedAccountId: v.string(),
    userId: v.string(),
    retry: v.optional(v.number()),
  },
  handler: async (ctx, { connectedAccountId, userId }): Promise<null> => {
    await queueCleanup(ctx, userId, [{ kind: "account", providerId: connectedAccountId }]);
    return null;
  },
});

/**
 * Delete one queued Composio account or session (`composioCleanup`, queued
 * by rows.enqueueProviderCleanup, never called from a public route). Skips
 * an id that is in use again or held by another runner's lease, and writes
 * only while its own lease (claimCleanup's `lease`) is still current. An
 * account to revoke is revoked first (POST .../revoke) and the 200 recorded
 * (`revokeConfirmedAt`) before the delete. Done on success or 404; a
 * network error, 429 or 5xx retries after 30s, 2m and 10m (scheduled by
 * rows.settleCleanup in the same write as the retry state); anything else,
 * or the last retry failing, leaves the entry on record with `failedAt`.
 * rows.sweepCleanup re-kicks a run that died.
 */
export const runProviderCleanup = internalAction({
  args: { cleanupId: v.id("composioCleanup") },
  handler: async (ctx, { cleanupId }): Promise<null> => {
    const claim = await ctx.runMutation(internal.connectors.rows.claimCleanup, { cleanupId });
    if (!claim) return null;
    const settle = (
      outcome: "deleted" | "gone" | "in-use" | "transient" | "permanent",
      extra: { error?: string; revokeError?: string } = {},
    ) =>
      ctx.runMutation(internal.connectors.rows.settleCleanup, {
        cleanupId,
        lease: claim.lease,
        outcome,
        ...extra,
      });
    if (claim.referenced) {
      await ctx.runMutation(internal.connectors.rows.settleCleanup, {
        cleanupId,
        lease: claim.lease,
        outcome: "in-use",
        snapshot: claim.snapshot,
      });
      return null;
    }
    try {
      const client = requireComposioClient();
      let revokeError: string | undefined;
      if (claim.revokeFirst) {
        // Revoke, then delete: a delete alone leaves the grant live upstream.
        try {
          const result = await client.revokeConnectedAccount(claim.providerId);
          if (result.confirmed) {
            const held = await ctx.runMutation(internal.connectors.rows.recordRevoke, {
              cleanupId,
              lease: claim.lease,
              revokedTokens: result.revokedTokens,
            });
            // A newer run took over; it revokes again (200, already revoked)
            // and records it.
            if (!held) return null;
          } else {
            // A 2xx without Composio's documented REVOKED answer: not proof.
            // Still delete, and keep the entry as failed.
            revokeError = "Composio's answer didn't confirm the revoke.";
          }
        } catch (error) {
          const status = error instanceof ComposioApiError ? error.status : undefined;
          if (status !== 400 && status !== 409 && !claim.deleteAnyway) throw error;
          // The toolkit can't be revoked programmatically, the account isn't
          // in a revokable state, or this is the last try after an ended
          // seat: still delete it, and keep the entry as failed so Settings
          // says the revoke wasn't confirmed.
          revokeError = "Composio couldn't revoke this app's access at the provider.";
        }
      }
      if (claim.kind === "account") {
        await client.deleteConnectedAccount(claim.providerId);
      } else {
        await client.deleteSession(claim.providerId);
      }
      await settle("deleted", revokeError ? { revokeError } : {});
    } catch (error) {
      const status = error instanceof ComposioApiError ? error.status : undefined;
      const message = error instanceof Error ? error.message : String(error);
      const transient =
        !(error instanceof ComposioNotConfiguredError) &&
        (status === undefined || status === 429 || status >= 500);
      // The retry (if any) is scheduled inside settleCleanup's transaction.
      await settle(status === 404 ? "gone" : transient ? "transient" : "permanent", status === 404 ? {} : { error: message });
      if (status !== 404 && !transient) {
        console.warn(`[connectors] couldn't clean up Composio ${claim.kind} ${claim.providerId}:`, message);
      }
    }
    return null;
  },
});

function queueCleanup(ctx: ActionCtx, userId: string, items: CleanupItem[]) {
  return ctx.runMutation(internal.connectors.rows.queueProviderCleanup, { userId, items });
}

async function requireUserId(ctx: ActionCtx): Promise<string> {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) throw new ConvexError("Sign in to manage connectors.");
  return identity.subject;
}

/** What it takes to connect one of this person's own rows. */
async function ownConnectConfig(
  ctx: ActionCtx,
  userId: string,
  serverId: Id<"mcpServers">,
): Promise<ConnectConfig> {
  const config: ConnectConfig | null = await ctx.runQuery(
    internal.connectors.rows.connectConfig,
    { serverId, userId },
  );
  if (!config) throw new ConvexError("That connector isn't yours to connect.");
  return config;
}

export function newAttemptId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Start (or restart) the hosted sign-in for one connector row: mint a link,
 * whose callback carries a fresh attempt id, from the row's unpinned link
 * session. A pinned session can't mint links for its toolkit
 * (composioApi.sessionBody), hence the separate session. There is one per
 * row (`linkSessionId`), created on first use and reused for every attempt
 * the way a single session served links before pinning, so nothing piles up
 * at Composio; it is replaced when Composio no longer knows it (404) or when
 * this attempt uses another auth config (authConfigs.ts), and deleted with the
 * row on disconnect. The attempt it minted gives way to the new one right
 * after. Its MCP URL is never stored, so nothing runs on it: the row keeps its current (pinned) execution session until the new
 * account commits and flow.pinSession replaces it. No-auth toolkits need no
 * link and go live right away on a stored session (no account to pin).
 */
async function beginConnect(
  ctx: ActionCtx,
  client: ComposioClient,
  userId: string,
  serverId: Id<"mcpServers">,
  config: ConnectConfig,
): Promise<{ redirectUrl: string | null }> {
  const siteUrl = process.env.CONVEX_SITE_URL;
  if (!siteUrl) throw new ConvexError("CONVEX_SITE_URL is not configured.");

  // Asked before each Composio request, so a member removed mid-connect
  // doesn't mint a session or a sign-in link. The row writes below re-check
  // the seat again inside their own transactions (connectors/rows.ts).
  const access = accessGateFor(ctx, userId);
  const requireSeat = async () => {
    if (!(await access.allowed())) throw membershipError("NOT_A_MEMBER");
  };

  const sessionConfig = {
    userId,
    toolkit: config.toolkit,
    authConfigId: config.authConfigId,
    tools: config.tools,
  };

  if (config.noAuth) {
    if (!config.sessionId) {
      await requireSeat();
      const session = await client.createSession(sessionConfig);
      // A refused write leaves no session behind: a gone row queues it in
      // setSession's own transaction, an ended seat (thrown) here.
      let stored: boolean;
      try {
        ({ stored } = await ctx.runMutation(internal.connectors.rows.setSession, {
          serverId,
          sessionId: session.sessionId,
          mcpUrl: session.mcpUrl,
          userId,
        }));
      } catch (error) {
        await queueCleanup(ctx, userId, [{ kind: "session", providerId: session.sessionId }]);
        throw error;
      }
      if (!stored) throw new ConvexError("This connector was removed while connecting.");
    }
    const marked = await ctx.runMutation(internal.connectors.rows.markConnected, {
      serverId,
    });
    if (marked.status === "access-ended") throw membershipError("NOT_A_MEMBER");
    if (marked.status !== "connected") {
      throw new ConvexError("This connector changed while connecting. Try again.");
    }
    return { redirectUrl: null };
  }

  // The row's link session, and the auth config of ours it signs in with.
  let { linkSessionId, linkAuthConfigId } = config;

  /** Create a link session and store it in place of the row's. A session
   *  the row refuses is queued for deletion: by setLinkSession itself (row
   *  gone, another click won) or here (ended seat, thrown). */
  const newLinkSession = async (ownConfigId: string | undefined): Promise<string> => {
    await requireSeat();
    const session = await client.createSession({
      ...sessionConfig,
      authConfigId: ownConfigId ?? config.authConfigId,
    });
    let result: { stored: boolean; current?: string };
    try {
      result = await ctx.runMutation(internal.connectors.rows.setLinkSession, {
        serverId,
        sessionId: session.sessionId,
        userId,
        ...(linkSessionId ? { expected: linkSessionId } : {}),
        ...(ownConfigId ? { authConfigId: ownConfigId } : {}),
      });
    } catch (error) {
      await queueCleanup(ctx, userId, [{ kind: "session", providerId: session.sessionId }]);
      throw error;
    }
    const stored = result.stored ? session.sessionId : result.current;
    if (!stored) throw new ConvexError("This connector was removed while connecting.");
    linkSessionId = stored;
    linkAuthConfigId = ownConfigId;
    return stored;
  };

  const attemptId = newAttemptId();
  const callback = new URL(CALLBACK_PATH, siteUrl);
  callback.searchParams.set("server", serverId);
  callback.searchParams.set("attempt", attemptId);

  const linkWith = async (ownConfigId: string | undefined) => {
    const mint = async (sessionId: string) => {
      await requireSeat();
      return client.createLink(sessionId, config.toolkit, callback.toString());
    };
    const reusable = linkAuthConfigId === ownConfigId ? linkSessionId : undefined;
    if (!reusable) return mint(await newLinkSession(ownConfigId));
    try {
      return await mint(reusable);
    } catch (error) {
      if (!(error instanceof ComposioApiError && error.status === 404)) throw error;
      // Composio no longer knows the stored link session: replace it once.
      return mint(await newLinkSession(ownConfigId));
    }
  };
  await requireSeat();
  const link = await withSmallestAccess(ctx, client, config, linkWith);
  // If this write is refused, no attempt is stored, so the link can never
  // connect (its callback's attempt id matches nothing), and the account the
  // link created is queued for deletion: by setAttempt itself, with the link
  // session, when the row was removed meanwhile; here when the seat ended.
  // Either way the caller gets an error, never the redirect.
  let stored: { status: "stored" | "gone" };
  try {
    stored = await ctx.runMutation(internal.connectors.rows.setAttempt, {
      serverId,
      attempt: {
        id: attemptId,
        connectedAccountId: link.connectedAccountId,
        startedAt: Date.now(),
        ...(linkAuthConfigId ? { authConfigId: linkAuthConfigId } : {}),
      },
      userId,
      linkSessionId,
    });
  } catch (error) {
    await queueCleanup(ctx, userId, [{ kind: "account", providerId: link.connectedAccountId }]);
    throw error;
  }
  if (stored.status !== "stored") {
    throw new ConvexError("This connector was removed while connecting.");
  }
  return { redirectUrl: link.redirectUrl };
}

/** beginConnect for a row the user already has, from Settings or the store. */
export async function startConnect(
  ctx: ActionCtx,
  userId: string,
  serverId: Id<"mcpServers">,
): Promise<{ redirectUrl: string | null }> {
  await refuseWhenTurnedOff(ctx, userId, "integrations");
  const config = await ownConnectConfig(ctx, userId, serverId);
  if (!(await hasCapabilityAccess(ctx, userId, "connectedApps"))) {
    throw new ConvexError(CONNECT_PAID_ONLY);
  }
  await takeOrRefuse(ctx, userId, "connect");
  try {
    return await beginConnect(ctx, requireComposioClient(), userId, serverId, config);
  } catch (error) {
    throw userFacing(error, CONNECT_REFUSED);
  }
}

/** Settings > Connectors: connect a toolkit by slug. */
export const connect = action({
  args: { toolkit: v.string() },
  handler: async (
    ctx,
    args,
  ): Promise<{ serverId: Id<"mcpServers">; redirectUrl: string | null }> => {
    const userId = await requireUserId(ctx);
    await refuseWhenTurnedOff(ctx, userId, "integrations");
    const toolkit = normalizeToolkitSlug(args.toolkit);
    if (!toolkit) throw new ConvexError("Pick a connector first.");
    if (!(await hasCapabilityAccess(ctx, userId, "connectedApps"))) {
      throw new ConvexError(CONNECT_PAID_ONLY);
    }
    // Refuse a new row past the per-user server cap before any Composio call
    // (the name lookup below can reach Composio). Reconnects always pass.
    const allowed: boolean = await ctx.runQuery(internal.connectors.rows.connectorRowAllowed, {
      userId,
      toolkit,
    });
    if (!allowed) throw new ConvexError(SERVER_LIMIT_MESSAGE);
    await takeOrRefuse(ctx, userId, "connect");
    try {
      const client = requireComposioClient();
      const cached: Doc<"composioToolkits"> | null = await ctx.runQuery(
        internal.connectors.sync.getCached,
        { slug: toolkit },
      );
      const ours = curatedToolkit(toolkit)?.name;
      const app = cached ?? (ours ? null : await client.getToolkit(toolkit));
      const name = app?.name ?? ours ?? toolkit;
      // Its card has no Connect button, or it has no card. This is for an
      // older page, and for anyone who asks without one.
      if (app?.needsOwnApp || !isOffered(app ?? { slug: toolkit, noAuth: false })) {
        throw new ConvexError(`${name} isn't available in FES AI yet.`);
      }
      const serverId: Id<"mcpServers"> = await ctx.runMutation(
        internal.connectors.rows.ensureConnectorRow,
        { userId, toolkit, name },
      );
      const config = await ownConnectConfig(ctx, userId, serverId);
      const { redirectUrl } = await beginConnect(ctx, client, userId, serverId, config);
      return { serverId, redirectUrl };
    } catch (error) {
      throw userFacing(error, CONNECT_REFUSED);
    }
  },
});

/** Reconnect or resume a row the user already has (Settings or store). */
export const reconnect = action({
  args: { serverId: v.id("mcpServers") },
  handler: async (ctx, args): Promise<{ redirectUrl: string | null }> =>
    startConnect(ctx, await requireUserId(ctx), args.serverId),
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
    // With none waiting, the page was opened again or the app was disconnected
    // meanwhile. Composio settles every link that comes back, so it is asked
    // either way; only the count and the words differ.
    const waiting: boolean = await ctx.runQuery(internal.connectors.rows.signInUnderWay, {
      userId,
    });
    await takeOrRefuse(ctx, userId, waiting ? "finish" : "revisit");
    try {
      const client = requireComposioClient();
      // Re-checked right before the redeem, not just at the action's entry:
      // redeeming is what activates the account, so a member removed since
      // entry leaves the connection unredeemed at Composio.
      if (!(await accessGateFor(ctx, userId).allowed())) {
        throw membershipError("NOT_A_MEMBER");
      }
      const { connectedAccountId, toolkit } = await client.completeAuth(
        sessionUri,
        userId,
      );
      // With no match (Composio activated an account for this signed-in
      // user that no attempt of theirs holds: an abandoned or replaced
      // link), the same mutation puts it on the durable cleanup queue, which
      // re-checks right before deleting that no row commits or attempts it.
      // The redeem above is an external call, so a crash between it and this
      // mutation can still leave the account; pinning keeps it unusable.
      const match = await ctx.runMutation(internal.connectors.rows.matchVerifiedAttempt, {
        userId,
        toolkit,
        connectedAccountId,
      });
      if (!match) {
        throw new ConvexError(
          waiting ? "This sign-in doesn't match a connection you started." : SIGN_IN_OVER,
        );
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
        // The attempt was replaced (or the row deleted) after the redeem
        // activated its account: queue cleanup the way the callback route
        // does (rows.cleanupSpentAttempt, superseded-attempt branch).
        await ctx.runMutation(internal.connectors.rows.cleanupSpentAttempt, {
          serverId: match.serverId,
          attemptId: match.attemptId,
          connectedAccountId,
          userId,
        });
        throw new ConvexError("This sign-in doesn't match a connection you started.");
      }
      // A reconnect's superseded account was queued for deletion by
      // markConnected itself.
      return { name: match.name };
    } catch (error) {
      throw userFacing(error, waiting ? SIGN_IN_NOT_FINISHED : SIGN_IN_OVER);
    }
  },
});

/**
 * Remove a connector. rows.disconnectRow deletes the row and, in the same
 * transaction, queues deletion of its committed account (revoking the grant
 * at the provider first when asked: "revoking", which Settings follows via
 * overview.revocations until Composio confirms), any in-flight attempt's account, and its
 * execution and link sessions (`composioCleanup`, retried by
 * runProviderCleanup). Any connect, commit or pin still in flight then finds
 * no row and queues whatever it made, so nothing outlives the row. A second
 * click finds the row gone and joins the first; asked to revoke, it upgrades
 * the queued entry of the committed account, or says it can't be revoked
 * any more (rows.disconnectRow). A missing key doesn't block removing the row; its
 * cleanup stays on record.
 */
export const disconnect = action({
  args: { serverId: v.id("mcpServers"), revoke: v.optional(v.boolean()) },
  handler: async (ctx, args): Promise<"removed" | "revoking"> => {
    const userId = await requireUserId(ctx);
    const result = await ctx.runMutation(internal.connectors.rows.disconnectRow, {
      serverId: args.serverId,
      userId,
      revoke: args.revoke === true,
    });
    if (result === "not-yours") throw new ConvexError("That connector isn't connected.");
    if (result === "revoke-unconfirmed") {
      throw new ConvexError(
        "This connector was already removed, so FES AI couldn't make sure its access was revoked. You can revoke it in that app's own account settings.",
      );
    }
    return result;
  },
});
