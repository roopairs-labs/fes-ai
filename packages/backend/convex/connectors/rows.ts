import { ConvexError, v } from "convex/values";

import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import {
  internalMutation,
  internalQuery,
  type MutationCtx,
  type QueryCtx,
} from "../_generated/server";
import { MAX_MCP_SERVERS_PER_USER, SERVER_LIMIT_MESSAGE } from "../mcpServers";
import { assertStillAllowed, isStillAllowed } from "../membership/guard";
import { appAccess } from "./appAccess";
import { keepsDefaults, markProven } from "./authConfigs";
import { curatedToolkit } from "./catalog";
import { COMPOSIO_API_BASE } from "./composioApi";
import { isFullRevoke, isLegacyComposio, needsPin } from "./state";
import { connectAttemptValidator, type ComposioInstall } from "./validators";

// Internal reads and writes on `mcpServers` rows that carry a Composio
// connector. The actions in flow.ts and http.ts call these; nothing here
// talks to Composio.
//
// Every write that starts or advances a connection (the row, the session,
// the attempt and its spend, "connected") re-reads the row owner's seat in
// its own transaction and refuses once it has ended: most throw
// NOT_A_MEMBER (assertStillAllowed); the attempt spend (useAttempt) and
// markConnected return "access-ended" instead, so the refusal's own writes
// (spend, cleanup queue, fail closed) commit. A member removed mid-OAuth
// therefore never gets a session or a live connection, whichever action or
// callback drives the step. Failure and removal writes (markError,
// deleteRow) are not gated.

/** Until a session exists the row has no MCP URL; runtime skips it anyway. */
export const PENDING_URL = COMPOSIO_API_BASE;

/** The current-shape install on a row, or null for legacy/non-Composio. */
export function currentInstall(
  row: Doc<"mcpServers"> | null,
): ComposioInstall | null {
  if (!row?.composio || isLegacyComposio(row.composio)) return null;
  return row.composio;
}

async function patchInstall(
  ctx: MutationCtx,
  row: Doc<"mcpServers">,
  install: ComposioInstall,
  extra: Partial<Doc<"mcpServers">> = {},
) {
  await ctx.db.patch(row._id, {
    composio: install,
    updatedAt: Date.now(),
    ...extra,
  });
}

/** The user's Settings connector row for a toolkit (store installs excluded). */
export async function findConnectorRow(
  ctx: QueryCtx,
  userId: string,
  toolkit: string,
): Promise<Doc<"mcpServers"> | null> {
  const rows = await ctx.db
    .query("mcpServers")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .collect();
  return (
    rows.find(
      (row) =>
        !row.integrationId && currentInstall(row)?.toolkit === toolkit,
    ) ?? null
  );
}

/** The user's row whose current attempt created this connected account. */
/**
 * Verified flow: find the caller's row whose attempt holds the account
 * Composio just redeemed. With no match (an abandoned or replaced link),
 * the account goes on the durable cleanup queue in this same mutation, so
 * the refusal and its cleanup commit together.
 */
export const matchVerifiedAttempt = internalMutation({
  args: { userId: v.string(), toolkit: v.string(), connectedAccountId: v.string() },
  handler: async (ctx, args) => {
    const rows = await ctx.db
      .query("mcpServers")
      .withIndex("by_user", (q) => q.eq("userId", args.userId))
      .collect();
    const row = rows.find((candidate) => {
      const install = currentInstall(candidate);
      return (
        install?.toolkit === args.toolkit &&
        install.attempt?.connectedAccountId === args.connectedAccountId
      );
    });
    const attempt = currentInstall(row ?? null)?.attempt;
    if (row && attempt) return { serverId: row._id, name: row.name, attemptId: attempt.id };
    await enqueueProviderCleanup(ctx, args.userId, [{ kind: "account", providerId: args.connectedAccountId }]);
    return null;
  },
});

/** Whether any sign-in this person started is still waiting to be finished. */
export const signInUnderWay = internalQuery({
  args: { userId: v.string() },
  handler: async (ctx, { userId }): Promise<boolean> => {
    const rows = await ctx.db
      .query("mcpServers")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect();
    return rows.some((row) => {
      const attempt = currentInstall(row)?.attempt;
      return attempt !== undefined && attempt.usedAt === undefined;
    });
  },
});

export const getRow = internalQuery({
  args: { serverId: v.id("mcpServers") },
  handler: async (ctx, { serverId }) => ctx.db.get(serverId),
});

/** Whether a new row fits under the per-user server cap. Counts every one
 *  of the user's rows (custom servers, store installs, connectors), the same
 *  count `mcpServers.addServer` uses. */
async function hasRoomForNewRow(ctx: QueryCtx, userId: string): Promise<boolean> {
  const rows = await ctx.db
    .query("mcpServers")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .take(MAX_MCP_SERVERS_PER_USER);
  return rows.length < MAX_MCP_SERVERS_PER_USER;
}

/**
 * Read-only pre-check for `flow.connect`, run before any Composio call: true
 * when the user already has a row for this toolkit (a reconnect, never new)
 * or a new row fits under the cap. `ensureConnectorRow` checks again in its
 * own transaction.
 */
export const connectorRowAllowed = internalQuery({
  args: { userId: v.string(), toolkit: v.string() },
  handler: async (ctx, { userId, toolkit }): Promise<boolean> =>
    (await findConnectorRow(ctx, userId, toolkit)) !== null || (await hasRoomForNewRow(ctx, userId)),
});

/** Create (or find) the user's row for a toolkit picked in Settings. An
 *  existing row is returned as is; a new one must fit under the cap. */
export const ensureConnectorRow = internalMutation({
  args: { userId: v.string(), toolkit: v.string(), name: v.string() },
  handler: async (ctx, args): Promise<Id<"mcpServers">> => {
    await assertStillAllowed(ctx, args.userId);
    const existing = await findConnectorRow(ctx, args.userId, args.toolkit);
    if (existing) return existing._id;
    if (!(await hasRoomForNewRow(ctx, args.userId))) {
      throw new ConvexError(SERVER_LIMIT_MESSAGE);
    }
    const now = Date.now();
    return ctx.db.insert("mcpServers", {
      userId: args.userId,
      name: args.name,
      url: PENDING_URL,
      enabled: true,
      authMode: "headers",
      headers: [],
      composio: { toolkit: args.toolkit, status: "pending" },
      createdAt: now,
      updatedAt: now,
    });
  },
});

export type ConnectConfig = {
  toolkit: string;
  sessionId?: string;
  linkSessionId?: string;
  linkAuthConfigId?: string;
  /** A store listing's auth config. */
  authConfigId?: string;
  tools?: readonly string[];
  noAuth: boolean;
};

/**
 * Everything a connect needs to know about a row: the toolkit, the session
 * to reuse, and the session config (a store listing's auth config and tool
 * list, or the curated list's tools).
 *
 * An app in appAccess.ts has its own tool list, whether or not it came from a
 * listing. For signing in it has its own auth config too (authConfigs.ts), and
 * the one here is what it falls back to.
 */
async function sessionSettings(
  ctx: QueryCtx,
  row: Doc<"mcpServers">,
  install: ComposioInstall,
): Promise<ConnectConfig> {
  const listing = row.integrationId ? await ctx.db.get(row.integrationId) : null;
  const cached = await ctx.db
    .query("composioToolkits")
    .withIndex("by_slug", (q) => q.eq("slug", install.toolkit))
    .unique();
  const listingTools = listing?.tools?.map((t) => t.name);
  const access = keepsDefaults(install.toolkit) ? null : appAccess(install.toolkit);
  return {
    toolkit: install.toolkit,
    sessionId: install.sessionId,
    linkSessionId: install.linkSessionId,
    linkAuthConfigId: install.linkAuthConfigId,
    authConfigId: listing?.composio?.authConfigId,
    tools:
      access?.tools ??
      (listingTools?.length ? listingTools : curatedToolkit(install.toolkit)?.tools),
    noAuth: listing?.composio?.noAuth === true || cached?.noAuth === true,
  };
}

export const connectConfig = internalQuery({
  args: { serverId: v.id("mcpServers"), userId: v.string() },
  handler: async (ctx, { serverId, userId }): Promise<ConnectConfig | null> => {
    const row = await ctx.db.get(serverId);
    const install = currentInstall(row);
    if (!row || !install || row.userId !== userId) return null;
    return sessionSettings(ctx, row, install);
  },
});

export type PinConfig = ConnectConfig & { userId: string };

/**
 * What flow.pinSession needs to create the row's pinned session, or null
 * when there is nothing to pin: the row is gone, isn't connected, has moved
 * to another account, or is already pinned to this one.
 */
export const pinConfig = internalQuery({
  args: { serverId: v.id("mcpServers"), connectedAccountId: v.string() },
  handler: async (ctx, { serverId, connectedAccountId }): Promise<PinConfig | null> => {
    const row = await ctx.db.get(serverId);
    const install = currentInstall(row);
    if (!row || !install || !needsPin(install)) return null;
    if (install.connectedAccountId !== connectedAccountId) return null;
    const settings = await sessionSettings(ctx, row, install);
    return {
      ...settings,
      // The account may come from our own auth config or from an older one.
      // Naming the account alone works for both.
      authConfigId: appAccess(install.toolkit) ? undefined : settings.authConfigId,
      userId: row.userId,
    };
  },
});

/** Queue flow.pinSession for a row's committed account (idempotent: the
 *  action re-reads pinConfig and setPinnedSession compares and sets). */
async function queuePin(ctx: MutationCtx, serverId: Id<"mcpServers">, connectedAccountId: string) {
  await ctx.scheduler.runAfter(0, internal.connectors.flow.pinSession, {
    serverId,
    connectedAccountId,
  });
}

type UnnamedAccount = { serverId: Id<"mcpServers">; connectedAccountId: string };

/** Ask Composio who signed in, off this transaction and in one job
 *  (flow.nameAccounts). */
async function queueAccountNames(ctx: MutationCtx, userId: string, accounts: UnnamedAccount[]) {
  if (accounts.length === 0) return;
  await ctx.scheduler.runAfter(0, internal.connectors.flow.nameAccounts, { userId, accounts });
}

/** Save what flow.nameAccounts heard, only while the row is still on that
 *  account. */
export const setAccountName = internalMutation({
  args: {
    serverId: v.id("mcpServers"),
    connectedAccountId: v.string(),
    accountName: v.union(v.string(), v.null()),
  },
  handler: async (ctx, args): Promise<null> => {
    const row = await ctx.db.get(args.serverId);
    const install = currentInstall(row);
    if (!row || install?.connectedAccountId !== args.connectedAccountId) return null;
    await patchInstall(ctx, row, { ...install, accountName: args.accountName });
    return null;
  },
});

export type CleanupItem = {
  kind: "account" | "session";
  providerId: string;
  /** Accounts only: revoke the grant at the provider before deleting. */
  revoke?: boolean;
  /** Accounts only: the row's committed account, which a later
   *  `disconnect({ revoke: true })` may still upgrade to a revoke. */
  committed?: boolean;
  /** What Settings shows a revoke status under. */
  toolkit?: string;
  name?: string;
};

const cleanupItemValidator = v.object({
  kind: v.union(v.literal("account"), v.literal("session")),
  providerId: v.string(),
  revoke: v.optional(v.boolean()),
  committed: v.optional(v.boolean()),
  toolkit: v.optional(v.string()),
  name: v.optional(v.string()),
});

/** Waits before each retry of a transient provider-cleanup failure. */
export const CLEANUP_RETRY_DELAYS_MS = [30_000, 2 * 60_000, 10 * 60_000];
/** The same for what a person's ended seat left behind, a day in all: they
 *  can't try again themselves. */
export const SEAT_ENDED_RETRY_DELAYS_MS = [...CLEANUP_RETRY_DELAYS_MS, 60 * 60_000, 4 * 60 * 60_000, 20 * 60 * 60_000];
const retryDelays = (entry: Doc<"composioCleanup">) =>
  entry.seatEnded ? SEAT_ENDED_RETRY_DELAYS_MS : CLEANUP_RETRY_DELAYS_MS;
/** How long a runner holds an entry while its requests are in flight. */
export const CLEANUP_LEASE_MS = 5 * 60_000;
/** An entry this far past `nextAttemptAt` with no runner is re-kicked by
 *  sweepCleanup (its scheduled run died or was never scheduled). */
export const CLEANUP_STALE_MS = 5 * 60_000;
/** How long Settings keeps saying "Access removed" after a confirmed full
 *  revoke. Partial and failed revokes stay until the user dismisses them. */
export const REVOKED_SHOWN_MS = 60 * 60_000;
const SWEEP_LIMIT = 100;

async function scheduleCleanup(ctx: MutationCtx, cleanupId: Id<"composioCleanup">, delayMs: number) {
  await ctx.scheduler.runAfter(delayMs, internal.connectors.flow.runProviderCleanup, { cleanupId });
}

/** An entry that wants a revoke not yet confirmed is pending again. */
function pendingRevoke(entry: Doc<"composioCleanup"> | null, revoke: boolean): Partial<Doc<"composioCleanup">> {
  return revoke && entry?.revokeConfirmedAt === undefined ? { revokeState: "pending" } : {};
}

/** Put a failed entry back in the queue, now. */
async function rearmCleanup(ctx: MutationCtx, entry: Doc<"composioCleanup">, patch: Partial<Doc<"composioCleanup">>) {
  await ctx.db.patch(entry._id, {
    ...patch,
    attempts: 0,
    failedAt: undefined,
    leaseUntil: undefined,
    dismissedAt: undefined,
    nextAttemptAt: Date.now(),
  });
  await scheduleCleanup(ctx, entry._id, 0);
}

/**
 * Durably queue deletion of Composio accounts and sessions
 * (`composioCleanup`, run by flow.runProviderCleanup). Each entry and its
 * scheduled run are written in the caller's transaction. One entry per
 * provider id: a pending entry is joined (a revoke request upgrades it), a
 * failed one is re-armed, and one already deleted at Composio is left as
 * is. An entry is removed once its delete succeeds, answers 404, or finds
 * the id in use again; a failure that outlasts the retries, or a revoke
 * Composio didn't confirm, stays with `failedAt` and `lastError`.
 */
export async function enqueueProviderCleanup(
  ctx: MutationCtx,
  userId: string,
  items: CleanupItem[],
  serverId?: Id<"mcpServers">,
  { seatEnded = false } = {},
): Promise<void> {
  const now = Date.now();
  for (const item of items) {
    const existing = await ctx.db
      .query("composioCleanup")
      .withIndex("by_providerId", (q) => q.eq("providerId", item.providerId))
      .first();
    if (existing) {
      if (existing.deletedAt !== undefined) continue;
      const revoke = existing.revoke === true || item.revoke === true;
      const extra: Partial<Doc<"composioCleanup">> = {
        ...(serverId && !existing.serverId ? { serverId } : {}),
        ...(item.committed && !existing.committed ? { committed: true } : {}),
        ...(item.toolkit && !existing.toolkit ? { toolkit: item.toolkit } : {}),
        ...(item.name && !existing.name ? { name: item.name } : {}),
        ...(seatEnded && !existing.seatEnded ? { seatEnded } : {}),
      };
      if (existing.failedAt !== undefined) {
        await rearmCleanup(ctx, existing, { ...extra, revoke, ...pendingRevoke(existing, revoke) });
      } else if (revoke !== (existing.revoke === true) || Object.keys(extra).length > 0) {
        await ctx.db.patch(existing._id, { ...extra, revoke, ...pendingRevoke(existing, revoke) });
      }
      continue;
    }
    const cleanupId = await ctx.db.insert("composioCleanup", {
      kind: item.kind,
      providerId: item.providerId,
      userId,
      ...(serverId ? { serverId } : {}),
      ...(item.revoke ? { revoke: true, revokeState: "pending" as const } : {}),
      ...(item.committed ? { committed: true } : {}),
      ...(item.toolkit ? { toolkit: item.toolkit } : {}),
      ...(item.name ? { name: item.name } : {}),
      ...(seatEnded ? { seatEnded } : {}),
      attempts: 0,
      createdAt: now,
      nextAttemptAt: now,
    });
    await scheduleCleanup(ctx, cleanupId, 0);
  }
}

/** Everything Composio holds for a row: committed and attempt accounts,
 *  execution and link sessions. */
function rowProviderItems(row: Doc<"mcpServers">, revoke: boolean): CleanupItem[] {
  const items: CleanupItem[] = [];
  const install = currentInstall(row);
  const committed = row.composio?.connectedAccountId;
  if (committed) {
    items.push({
      kind: "account",
      providerId: committed,
      committed: true,
      name: row.name,
      ...(install?.toolkit ? { toolkit: install.toolkit } : {}),
      ...(revoke ? { revoke } : {}),
    });
  }
  const attemptAccount = install?.attempt?.connectedAccountId;
  if (attemptAccount && attemptAccount !== committed) {
    items.push({ kind: "account", providerId: attemptAccount });
  }
  for (const sessionId of [install?.sessionId, install?.linkSessionId]) {
    if (sessionId) items.push({ kind: "session", providerId: sessionId });
  }
  return items;
}

/**
 * Delete a connector row and queue cleanup of everything it holds at
 * Composio, in one transaction. Every later connect, commit or pin write
 * then finds no row and refuses (queueing what it made), so nothing can
 * appear behind this snapshot. Used by flow.disconnect, by store uninstall
 * (mcpServers.removeServer) and when the person's seat ends (seatEnd.ts).
 */
export async function removeRowWithProviderCleanup(
  ctx: MutationCtx,
  row: Doc<"mcpServers">,
  revoke: boolean,
  options: { seatEnded?: boolean } = {},
): Promise<void> {
  if (row.composio) {
    await enqueueProviderCleanup(ctx, row.userId, rowProviderItems(row, revoke), row._id, options);
  }
  await ctx.db.delete(row._id);
}

/** Queue provider cleanup from an action (a refused write that threw). */
export const queueProviderCleanup = internalMutation({
  args: { userId: v.string(), items: v.array(cleanupItemValidator) },
  handler: async (ctx, { userId, items }) => {
    await enqueueProviderCleanup(ctx, userId, items);
    return null;
  },
});

/**
 * Settings disconnect: remove the caller's connector row and queue its
 * provider cleanup. Not gated on the seat: removal never is.
 *
 * "revoking" never claims the grant is revoked: it means a revoke is queued
 * for the committed account, and Settings follows that entry
 * (overview.revocations) to "Access removed" only once Composio confirmed
 * the revoke request itself. A row already gone (another disconnect or a
 * store uninstall won) counts as removed, so a second click joins the first;
 * a revoke asked for then upgrades the queued entry. When the account is
 * already deleted without a confirmed revoke, or no entry is left,
 * Composio can't revoke it any more and the caller is told so.
 */
export const disconnectRow = internalMutation({
  args: { serverId: v.id("mcpServers"), userId: v.string(), revoke: v.boolean() },
  handler: async (ctx, args): Promise<"removed" | "revoking" | "revoke-unconfirmed" | "not-yours"> => {
    const row = await ctx.db.get(args.serverId);
    if (row) {
      if (row.userId !== args.userId || !row.composio) return "not-yours";
      await removeRowWithProviderCleanup(ctx, row, args.revoke);
      return args.revoke && row.composio.connectedAccountId ? "revoking" : "removed";
    }
    if (!args.revoke) return "removed";
    const entries = await ctx.db
      .query("composioCleanup")
      .withIndex("by_serverId", (q) => q.eq("serverId", args.serverId))
      .take(10);
    const committed = entries.find(
      (entry) => entry.kind === "account" && entry.committed === true && entry.userId === args.userId,
    );
    if (!committed) return "revoke-unconfirmed";
    if (committed.revokeConfirmedAt !== undefined) return "revoking";
    if (committed.deletedAt !== undefined) return "revoke-unconfirmed";
    if (committed.failedAt !== undefined) {
      await rearmCleanup(ctx, committed, { revoke: true, ...pendingRevoke(committed, true) });
    } else if (committed.revoke !== true) {
      await ctx.db.patch(committed._id, { revoke: true, revokeState: "pending", dismissedAt: undefined });
    }
    return "revoking";
  },
});

function holdsLease(entry: Doc<"composioCleanup"> | null, lease: number): entry is Doc<"composioCleanup"> {
  return entry !== null && entry.leaseSeq === lease && entry.leaseUntil !== undefined;
}

/**
 * Take an entry for one run (flow.runProviderCleanup): null when it is gone,
 * settled, or another runner's lease is still live. The returned `lease`
 * must match for recordRevoke and settleCleanup to write, so a run that
 * comes back after its lease expired and a newer run took over changes
 * nothing. Says whether the id is in use again (then it is just settled)
 * and whether a revoke still has to go out first.
 */
export const claimCleanup = internalMutation({
  args: { cleanupId: v.id("composioCleanup") },
  handler: async (ctx, { cleanupId }) => {
    const entry = await ctx.db.get(cleanupId);
    const now = Date.now();
    if (!entry || entry.failedAt !== undefined || entry.deletedAt !== undefined) return null;
    if (entry.leaseUntil !== undefined && entry.leaseUntil > now) return null;
    const lease = (entry.leaseSeq ?? 0) + 1;
    await ctx.db.patch(cleanupId, { leaseUntil: now + CLEANUP_LEASE_MS, leaseSeq: lease });
    const referenced =
      entry.kind === "account"
        ? await accountStillReferenced(ctx, entry.providerId, entry.userId)
        : await sessionStillReferenced(ctx, entry.providerId, entry.userId);
    return {
      lease,
      kind: entry.kind,
      providerId: entry.providerId,
      revokeFirst: entry.kind === "account" && entry.revoke === true && entry.revokeConfirmedAt === undefined,
      // After this one, an account whose seat ended goes even if it can't be
      // revoked.
      deleteAnyway: entry.seatEnded === true && retryDelays(entry)[entry.attempts] === undefined,
      // What the entry asked for at claim time; an in-use settle checks it.
      snapshot: { revoke: entry.revoke === true, committed: entry.committed === true },
      referenced,
    };
  },
});

/** Composio answered 200 to the revoke request: record it (lease holder only). */
export const recordRevoke = internalMutation({
  args: {
    cleanupId: v.id("composioCleanup"),
    lease: v.number(),
    revokedTokens: v.array(v.union(v.literal("access_token"), v.literal("refresh_token"), v.literal("credential"))),
  },
  handler: async (ctx, { cleanupId, lease, revokedTokens }): Promise<boolean> => {
    const entry = await ctx.db.get(cleanupId);
    if (!holdsLease(entry, lease)) return false;
    await ctx.db.patch(cleanupId, {
      revokeConfirmedAt: Date.now(),
      revokedTokens,
      revokeState: isFullRevoke(revokedTokens) ? "removed" : "partial",
    });
    return true;
  },
});

/**
 * Record a run's outcome (lease holder only; a stale run is a no-op) and,
 * for a retry, schedule the next run in this same transaction, so a runner
 * that dies after the write can't strand the entry.
 * - "deleted" (2xx) or "gone" (404): done. An entry that wanted a revoke is
 *   kept: as a confirmed tombstone (shown, then purged) when Composio
 *   confirmed the revoke, or as failed when it didn't, since a deleted
 *   account can't be revoked through Composio and a 404 proves only that
 *   the account is gone, not that its grant was revoked.
 * - "in-use": the id belongs to a live row again; dropped.
 * - "transient": network, 429 or 5xx; retried after 30s, 2m and 10m.
 * - "permanent": failed now, except after an ended seat, which is retried
 *   like the rest: our own key can be the reason, and nobody else will ask.
 */
export const settleCleanup = internalMutation({
  args: {
    cleanupId: v.id("composioCleanup"),
    lease: v.number(),
    outcome: v.union(
      v.literal("deleted"),
      v.literal("gone"),
      v.literal("in-use"),
      v.literal("transient"),
      v.literal("permanent"),
    ),
    error: v.optional(v.string()),
    /** Why the revoke didn't go through when the delete still did. */
    revokeError: v.optional(v.string()),
    /** In-use only: claimCleanup's snapshot of what the entry asked for. */
    snapshot: v.optional(v.object({ revoke: v.boolean(), committed: v.boolean() })),
  },
  handler: async (
    ctx,
    { cleanupId, lease, outcome, error, revokeError, snapshot },
  ): Promise<"settled" | "stale"> => {
    const entry = await ctx.db.get(cleanupId);
    if (!holdsLease(entry, lease)) return "stale";
    const now = Date.now();
    // A revoke that fails before Composio confirmed it is a failed revoke;
    // a confirmed one keeps its state even if the delete after it fails.
    const failedRevoke: Partial<Doc<"composioCleanup">> =
      entry.revoke === true && entry.revokeConfirmedAt === undefined ? { revokeState: "failed" } : {};
    const fail = (message: string, extra: Partial<Doc<"composioCleanup">> = {}) =>
      ctx.db.patch(cleanupId, {
        ...extra,
        ...failedRevoke,
        attempts: entry.attempts + 1,
        lastError: message.slice(0, 300),
        failedAt: now,
        leaseUntil: undefined,
        nextAttemptAt: undefined,
      });
    if (outcome === "in-use") {
      // Re-check in this transaction: between the claim and now a
      // disconnect may have removed the row that used the id and merged
      // its revoke into this entry. Drop the entry only if the id is still
      // in use and the entry asks for nothing new; otherwise run it again.
      const stillReferenced =
        entry.kind === "account"
          ? await accountStillReferenced(ctx, entry.providerId, entry.userId)
          : await sessionStillReferenced(ctx, entry.providerId, entry.userId);
      const changed =
        snapshot === undefined ||
        snapshot.revoke !== (entry.revoke === true) ||
        snapshot.committed !== (entry.committed === true);
      if (stillReferenced && !changed) {
        await ctx.db.delete(cleanupId);
        return "settled";
      }
      await ctx.db.patch(cleanupId, { leaseUntil: undefined, nextAttemptAt: now });
      await scheduleCleanup(ctx, cleanupId, 0);
      return "settled";
    }
    if (outcome === "deleted" || outcome === "gone") {
      const wantsRevoke = entry.kind === "account" && entry.revoke === true;
      if (!wantsRevoke) {
        await ctx.db.delete(cleanupId);
      } else if (entry.revokeConfirmedAt !== undefined) {
        await ctx.db.patch(cleanupId, {
          deletedAt: now,
          leaseUntil: undefined,
          nextAttemptAt: undefined,
          // Only a full revoke may disappear on its own; a partial one is a
          // warning the user must see and dismiss.
          ...(isFullRevoke(entry.revokedTokens ?? []) ? { purgeAfter: now + REVOKED_SHOWN_MS } : {}),
        });
      } else {
        await fail(
          revokeError ??
            (outcome === "gone"
              ? "The account was already gone at Composio, so its access couldn't be revoked there."
              : "It was deleted before the revoke went out, so its access couldn't be revoked there."),
          { deletedAt: now },
        );
      }
      return "settled";
    }
    const delay = retryDelays(entry)[entry.attempts];
    if ((outcome === "permanent" && !entry.seatEnded) || delay === undefined) {
      if (entry.seatEnded) console.error("ended_connection_left_at_composio", { cleanupId });
      await fail(error ?? "Couldn't delete it.");
      return "settled";
    }
    await ctx.db.patch(cleanupId, {
      attempts: entry.attempts + 1,
      ...(error ? { lastError: error.slice(0, 300) } : {}),
      leaseUntil: undefined,
      nextAttemptAt: now + delay,
    });
    await scheduleCleanup(ctx, cleanupId, delay);
    return "settled";
  },
});

/**
 * Cron (crons.ts, every 10 minutes): re-kick cleanup entries whose run is
 * overdue by more than CLEANUP_STALE_MS with no live lease, i.e. a run that
 * died before settling or was never scheduled, and purge confirmed revokes
 * Settings no longer shows. Bounded per sweep; pushing `nextAttemptAt` to
 * now means a re-kick that dies again is picked up on a later sweep, and
 * the lease in claimCleanup keeps two runners apart.
 */
export const sweepCleanup = internalMutation({
  args: {},
  handler: async (ctx): Promise<number> => {
    const now = Date.now();
    const due = await ctx.db
      .query("composioCleanup")
      .withIndex("by_nextAttemptAt", (q) => q.gt("nextAttemptAt", 0).lt("nextAttemptAt", now - CLEANUP_STALE_MS))
      .take(SWEEP_LIMIT);
    let kicked = 0;
    for (const entry of due) {
      if (entry.failedAt !== undefined) continue;
      if (entry.leaseUntil !== undefined && entry.leaseUntil > now) continue;
      await ctx.db.patch(entry._id, { nextAttemptAt: now });
      await scheduleCleanup(ctx, entry._id, 0);
      kicked += 1;
    }
    const expired = await ctx.db
      .query("composioCleanup")
      .withIndex("by_purgeAfter", (q) => q.gt("purgeAfter", 0).lt("purgeAfter", now))
      .take(SWEEP_LIMIT);
    for (const entry of expired) await ctx.db.delete(entry._id);
    return kicked;
  },
});

/** Whether a session id is a row's execution or link session (owner's rows,
 *  bounded scan; there is no index on session ids). */
async function sessionStillReferenced(ctx: QueryCtx, sessionId: string, userId: string) {
  const rows = await ctx.db
    .query("mcpServers")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .take(500);
  return rows.some((row) => {
    const install = currentInstall(row);
    return install?.sessionId === sessionId || install?.linkSessionId === sessionId;
  });
}

/**
 * Record the session flow.pinSession created pinned to `connectedAccountId`,
 * only if the row is still connected on that account, not already pinned to
 * it, and its owner still holds a seat. In the same transaction it queues
 * deletion of the session it replaced, or, when it wrote nothing (row gone,
 * moved on, owner removed), of the session the caller just created.
 */
export const setPinnedSession = internalMutation({
  args: {
    serverId: v.id("mcpServers"),
    connectedAccountId: v.string(),
    sessionId: v.string(),
    mcpUrl: v.string(),
    /** The row owner, for queueing cleanup when the row is gone. */
    userId: v.string(),
  },
  handler: async (
    ctx,
    args,
  ): Promise<
    | { status: "pinned"; replacedSessionId: string | null }
    | { status: "stale" }
    | { status: "access-ended" }
  > => {
    const row = await ctx.db.get(args.serverId);
    const install = currentInstall(row);
    const discard = () =>
      enqueueProviderCleanup(ctx, row?.userId ?? args.userId, [
        { kind: "session", providerId: args.sessionId },
      ]);
    if (
      !row ||
      !install ||
      !needsPin(install) ||
      install.connectedAccountId !== args.connectedAccountId
    ) {
      await discard();
      return { status: "stale" };
    }
    if (!(await isStillAllowed(ctx, row.userId))) {
      await discard();
      return { status: "access-ended" };
    }
    await patchInstall(
      ctx,
      row,
      { ...install, sessionId: args.sessionId, pinnedAccountId: args.connectedAccountId },
      { url: args.mcpUrl },
    );
    if (install.accountAuthConfigId) await markProven(ctx, install.toolkit, install.accountAuthConfigId);
    const replaced =
      install.sessionId &&
      install.sessionId !== args.sessionId &&
      install.sessionId !== install.linkSessionId
        ? install.sessionId
        : null;
    if (replaced) await enqueueProviderCleanup(ctx, row.userId, [{ kind: "session", providerId: replaced }]);
    return { status: "pinned", replacedSessionId: replaced };
  },
});

/**
 * Composio refused to pin a session to the committed account for good (a
 * 4xx: the account was deleted, disabled or doesn't belong to the user). The
 * row was never usable on that account, so it asks for a reconnect.
 */
export const markPinFailed = internalMutation({
  args: { serverId: v.id("mcpServers"), connectedAccountId: v.string(), error: v.string() },
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.serverId);
    const install = currentInstall(row);
    if (!row || !install || !needsPin(install)) return null;
    if (install.connectedAccountId !== args.connectedAccountId) return null;
    const now = Date.now();
    await patchInstall(
      ctx,
      row,
      { ...install, status: "needs_reconnect", lastCheckedAt: now },
      { authExpiredAt: row.authExpiredAt ?? now, lastError: args.error },
    );
    return null;
  },
});

/** Most rows one user's Settings visit queues for pinning at once. */
const PIN_QUEUE_LIMIT = 50;

/**
 * Settings open (sync.refreshIfStale): queue pinning for the user's
 * connected rows whose session isn't pinned to their committed account, such
 * as rows connected before pinning existed or a pin that ran out of retries.
 * Also asks for the account name of connected rows that never got an answer,
 * except store installs: no screen shows theirs.
 */
export const queueUnpinnedForUser = internalMutation({
  args: { userId: v.string() },
  handler: async (ctx, { userId }): Promise<number> => {
    const rows = await ctx.db
      .query("mcpServers")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .take(500);
    const unnamed: UnnamedAccount[] = [];
    let queued = 0;
    for (const row of rows) {
      const install = currentInstall(row);
      if (!install?.connectedAccountId || install.status !== "connected") continue;
      if (install.accountName === undefined && !row.integrationId) {
        unnamed.push({ serverId: row._id, connectedAccountId: install.connectedAccountId });
      }
      if (!needsPin(install) || queued >= PIN_QUEUE_LIMIT) continue;
      await queuePin(ctx, row._id, install.connectedAccountId);
      queued += 1;
    }
    await queueAccountNames(ctx, userId, unnamed);
    return queued;
  },
});

export const setSession = internalMutation({
  args: {
    serverId: v.id("mcpServers"),
    sessionId: v.string(),
    mcpUrl: v.string(),
    /** The row owner, for queueing cleanup when the row is gone. */
    userId: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<{ stored: boolean }> => {
    const row = await ctx.db.get(args.serverId);
    const install = currentInstall(row);
    if (!row || !install) {
      const owner = row?.userId ?? args.userId;
      if (owner) await enqueueProviderCleanup(ctx, owner, [{ kind: "session", providerId: args.sessionId }]);
      return { stored: false };
    }
    await assertStillAllowed(ctx, row.userId);
    await patchInstall(
      ctx,
      row,
      { ...install, sessionId: args.sessionId },
      { url: args.mcpUrl },
    );
    return { stored: true };
  },
});

/**
 * Store the row's link session (flow.beginConnect), only while the row still
 * holds `expected` (undefined: none yet), for a seated owner. A session it
 * doesn't store (row gone, or another click stored one first, returned as
 * `current`) is queued for deletion in the same transaction. A refusal for
 * an ended seat throws, and the caller queues it (flow.beginConnect).
 */
export const setLinkSession = internalMutation({
  args: {
    serverId: v.id("mcpServers"),
    sessionId: v.string(),
    expected: v.optional(v.string()),
    /** The auth config of ours it signs people in with (authConfigs.ts). */
    authConfigId: v.optional(v.string()),
    userId: v.string(),
  },
  handler: async (ctx, args): Promise<{ stored: boolean; current?: string }> => {
    const row = await ctx.db.get(args.serverId);
    const install = currentInstall(row);
    const discard = () =>
      enqueueProviderCleanup(ctx, row?.userId ?? args.userId, [
        { kind: "session", providerId: args.sessionId },
      ]);
    if (!row || !install) {
      await discard();
      return { stored: false };
    }
    await assertStillAllowed(ctx, row.userId);
    if (install.linkSessionId !== args.expected) {
      await discard();
      return { stored: false, ...(install.linkSessionId ? { current: install.linkSessionId } : {}) };
    }
    // The replaced link session is queued too. Composio may have answered 404
    // for it already; a 404 there just settles the entry.
    if (args.expected) {
      await enqueueProviderCleanup(ctx, row.userId, [{ kind: "session", providerId: args.expected }]);
    }
    await patchInstall(ctx, row, {
      ...install,
      linkSessionId: args.sessionId,
      linkAuthConfigId: args.authConfigId,
    });
    return { stored: true };
  },
});

/**
 * Store a freshly minted attempt. When the row is gone (removed while the
 * link was being minted) nothing is stored: the minted account and the link
 * session it came from are queued for deletion in this transaction and the
 * caller reports an error instead of a redirect. An ended seat throws; the
 * caller queues the minted account. An attempt this replaces can't connect
 * any more, so its account is queued for deletion too.
 */
export const setAttempt = internalMutation({
  args: {
    serverId: v.id("mcpServers"),
    attempt: connectAttemptValidator,
    /** The row owner and the link session used, for cleanup on refusal.
     *  Optional only for callers from before these existed. */
    userId: v.optional(v.string()),
    linkSessionId: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<{ status: "stored" | "gone" }> => {
    const row = await ctx.db.get(args.serverId);
    const install = currentInstall(row);
    if (!row || !install) {
      const owner = row?.userId ?? args.userId;
      if (owner) {
        await enqueueProviderCleanup(ctx, owner, [
          { kind: "account", providerId: args.attempt.connectedAccountId },
          ...(args.linkSessionId ? [{ kind: "session" as const, providerId: args.linkSessionId }] : []),
        ]);
      }
      return { status: "gone" };
    }
    await assertStillAllowed(ctx, row.userId);
    // The baseline is read here, server-side, never taken from the caller.
    const { baselineAccountId: _ignored, ...attempt } = args.attempt;
    const replaced = install.attempt;
    const next: ComposioInstall = {
      ...install,
      attempt: {
        ...attempt,
        ...(install.connectedAccountId ? { baselineAccountId: install.connectedAccountId } : {}),
      },
    };
    await patchInstall(ctx, row, next);
    if (replaced) await queueOrphanCleanup(ctx, next, replaced.connectedAccountId, replaced.id, row.userId);
    return { status: "stored" };
  },
});

/**
 * Queue deletion of the provider account of a sign-in that was refused,
 * failed, or was replaced by a newer one.
 *
 * Execution sessions are pinned to the committed account (flow.pinSession),
 * so a refused account can't be used by the row. It would still sit ACTIVE
 * at Composio under the user, invisible to disconnect, so it is deleted. The account id
 * always comes from the attempt stored server-side, never from callback
 * input, and the row's committed account (or a newer attempt's) is never
 * queued. It goes on the durable cleanup queue (`composioCleanup`, run by
 * flow.runProviderCleanup off the public request), written in the caller's
 * transaction, so a worker that dies can't drop it: retries are scheduled
 * in the settling write and the sweeper re-kicks a run that died. Right
 * before each delete, claimCleanup re-checks accountStillReferenced.
 */
async function queueOrphanCleanup(
  ctx: MutationCtx,
  install: ComposioInstall | null,
  connectedAccountId: string,
  attemptId: string,
  userId: string,
): Promise<boolean> {
  if (connectedAccountId === install?.connectedAccountId) return false;
  const current = install?.attempt;
  if (current && current.id !== attemptId && current.connectedAccountId === connectedAccountId) {
    return false;
  }
  // Durable: the entry and its first run are written in this transaction.
  await enqueueProviderCleanup(ctx, userId, [{ kind: "account", providerId: connectedAccountId }]);
  return true;
}

/**
 * Whether a provider account is still in use anywhere, checked by
 * claimCleanup right before each delete: the committed account of ANY
 * connector row (index lookup), or the account of an attempt that hasn't
 * been handed to cleanup (a live sign-in, or one spent and still
 * finishing). Attempt accounts are minted for the row owner's own session,
 * so only that owner's rows can hold such an attempt; there is no index on
 * the attempt, so it's a bounded scan of the owner's rows (by_user).
 */

async function accountStillReferenced(
  ctx: QueryCtx,
  connectedAccountId: string,
  userId: string,
): Promise<boolean> {
  const committed = await ctx.db
      .query("mcpServers")
      .withIndex("by_composio_connectedAccountId", (q) =>
        q.eq("composio.connectedAccountId", connectedAccountId),
      )
      .first();
    if (committed) return true;
    const rows = await ctx.db
      .query("mcpServers")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .take(500);
    return rows.some((row) => {
      const attempt = currentInstall(row)?.attempt;
      return (
        attempt?.connectedAccountId === connectedAccountId &&
        attempt.cleanupQueuedAt === undefined
      );
    });
}

/**
 * Fail closed after a refused reconnect. Sessions are now pinned to the
 * committed account, so the refused account can't be picked by a pinned
 * session; this stays as defense in depth for rows still on a session
 * created before pinning (isComposioReady already skips those). A row that
 * already has a committed account is therefore put in "needs_reconnect"
 * (isComposioReady false), which keeps it out of chat (inference.ts),
 * bindings (artifactData.ts) and every other MCP use until the user
 * reconnects and the next committed account is chosen on purpose. A row
 * with no committed account is still pending and already unusable.
 */
function failClosed(
  row: Doc<"mcpServers">,
  install: ComposioInstall,
  rejectedAccountId: string,
  /** The refused attempt's baseline: the row's committed account when it
   *  started. Only a row still on that account is closed, so an older
   *  callback finishing late never closes a connection made after it. */
  baselineAccountId: string | undefined,
  /** The refused attempt's id. An attempt created before baselines existed
   *  has none; while it is still the row's current attempt, nothing newer
   *  has committed, so the row's committed account is its baseline. A
   *  superseded legacy attempt keeps no baseline and never closes the row. */
  attemptId: string,
  now: number,
): { install: ComposioInstall; extra: Partial<Doc<"mcpServers">> } {
  const baseline =
    baselineAccountId ??
    (install.attempt?.id === attemptId ? install.connectedAccountId : undefined);
  if (
    !install.connectedAccountId ||
    install.connectedAccountId === rejectedAccountId ||
    install.connectedAccountId !== baseline
  ) {
    return { install, extra: {} };
  }
  return {
    install: { ...install, status: "needs_reconnect", lastCheckedAt: now },
    extra: {
      authExpiredAt: row.authExpiredAt ?? now,
      lastError: "A sign-in for this connector was refused. Reconnect to keep using it.",
    },
  };
}

/**
 * Spend an attempt on its first callback, atomically. With a `nextId` only
 * the link is spent: the attempt goes on under that id, for the one browser
 * that is told it (finish.handOver).
 *
 * - "fresh": this callback may go on to finish the connection. Carries the
 *   account id stored on the attempt, for cleanup if a later step refuses.
 * - "spent": another callback already used it (a replayed or double-fired
 *   link) or it was replaced. Nothing changes and nothing is queued.
 * - "access-ended": the row owner's seat has ended. The attempt is spent in
 *   this same write, so a later replay (even after a re-seat) can't use it,
 *   and cleanup of its provider account is queued here, once. A row with a
 *   committed account is put in "needs_reconnect" in the same write
 *   (failClosed). The callback itself makes no provider call.
 */
export const useAttempt = internalMutation({
  args: { serverId: v.id("mcpServers"), attemptId: v.string(), nextId: v.optional(v.string()) },
  handler: async (
    ctx,
    args,
  ): Promise<
    | { status: "fresh"; connectedAccountId: string; baselineAccountId?: string }
    | { status: "spent" }
    | { status: "access-ended" }
  > => {
    const row = await ctx.db.get(args.serverId);
    const install = currentInstall(row);
    const attempt = install?.attempt;
    if (!row || !install || attempt?.id !== args.attemptId || attempt.usedAt) {
      return { status: "spent" };
    }
    const now = Date.now();
    if (await isStillAllowed(ctx, row.userId)) {
      const next = args.nextId ? { ...attempt, id: args.nextId } : { ...attempt, usedAt: now };
      await patchInstall(ctx, row, { ...install, attempt: next });
      return {
        status: "fresh",
        connectedAccountId: attempt.connectedAccountId,
        ...(attempt.baselineAccountId ? { baselineAccountId: attempt.baselineAccountId } : {}),
      };
    }
    const queued = await queueOrphanCleanup(
      ctx,
      install,
      attempt.connectedAccountId,
      attempt.id,
      row.userId,
    );
    const closed = failClosed(
      row,
      install,
      attempt.connectedAccountId,
      attempt.baselineAccountId,
      attempt.id,
      now,
    );
    await patchInstall(
      ctx,
      row,
      {
        ...closed.install,
        attempt: { ...attempt, usedAt: now, ...(queued ? { cleanupQueuedAt: now } : {}) },
      },
      closed.extra,
    );
    return { status: "access-ended" };
  },
});

/**
 * After a "fresh" spend, a later step refused the sign-in (the seat ended
 * before markConnected, or the row went stale). Queue cleanup of the spent
 * attempt's provider account, once.
 *
 * When the attempt is still on the row, its stored account id is used and
 * `cleanupQueuedAt` is the claim. When it is gone (replaced, or the row was
 * deleted), `connectedAccountId` is the one useAttempt returned from the
 * stored attempt; only the single callback that spent the attempt can get
 * here, so it still runs at most once.
 *
 * Either way, a row that still exists with a committed account is put in
 * "needs_reconnect" here (failClosed): the row is identified by the server
 * id the callback read and the attempt this callback itself spent.
 */
export const cleanupSpentAttempt = internalMutation({
  args: {
    serverId: v.id("mcpServers"),
    attemptId: v.string(),
    connectedAccountId: v.string(),
    /** The row owner, from the row the callback read (the row may be gone). */
    userId: v.string(),
    /** The spent attempt's baseline, as useAttempt returned it. */
    baselineAccountId: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<boolean> => {
    const row = await ctx.db.get(args.serverId);
    const install = currentInstall(row);
    const attempt = install?.attempt;
    const now = Date.now();
    if (row && install && attempt?.id === args.attemptId) {
      if (attempt.usedAt === undefined || attempt.cleanupQueuedAt !== undefined) return false;
      const queued = await queueOrphanCleanup(
        ctx,
        install,
        attempt.connectedAccountId,
        attempt.id,
        row.userId,
      );
      const closed = failClosed(
        row,
        install,
        attempt.connectedAccountId,
        attempt.baselineAccountId,
        attempt.id,
        now,
      );
      await patchInstall(
        ctx,
        row,
        { ...closed.install, attempt: { ...attempt, ...(queued ? { cleanupQueuedAt: now } : {}) } },
        closed.extra,
      );
      return queued;
    }
    // The attempt was replaced or the row deleted after this callback spent it.
    const queued = await queueOrphanCleanup(
      ctx,
      install,
      args.connectedAccountId,
      args.attemptId,
      row?.userId ?? args.userId,
    );
    if (row && install) {
      const closed = failClosed(
        row,
        install,
        args.connectedAccountId,
        args.baselineAccountId,
        args.attemptId,
        now,
      );
      if (closed.install !== install) await patchInstall(ctx, row, closed.install, closed.extra);
    }
    return queued;
  },
});

/** What markConnected did. "stale": the row, its install or the attempt is
 *  gone or replaced, so nothing was connected and callers must not report
 *  success. */
export type MarkConnectedResult =
  | { status: "connected"; replaced: string | null }
  | { status: "stale" }
  | { status: "access-ended" };

/**
 * Flip a row live. With an `attemptId`, only if that attempt is still the
 * current one, so a stale callback can't overwrite a newer connect. Returns
 * the account this replaced (for best-effort cleanup at Composio), or
 * `stale` when nothing was connected.
 *
 * Once the owner's seat has ended it returns `access-ended` instead of
 * throwing, so its own writes commit: the attempt is spent, cleanup of its
 * provider account is queued and the row fails closed (same baseline rule
 * as failClosed), all in this transaction. Callers treat it as refused.
 *
 * Committing an account queues flow.pinSession in the same transaction. The
 * row stays unusable (state.isComposioReady) until that records a session
 * pinned to exactly this account, so it never runs on a session that could
 * fall back to another of the user's accounts.
 */
export const markConnected = internalMutation({
  args: {
    serverId: v.id("mcpServers"),
    attemptId: v.optional(v.string()),
    connectedAccountId: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<MarkConnectedResult> => {
    const row = await ctx.db.get(args.serverId);
    const install = currentInstall(row);
    if (!row || !install) return { status: "stale" };
    if (args.attemptId && install.attempt?.id !== args.attemptId) {
      return { status: "stale" };
    }
    const now = Date.now();
    if (!(await isStillAllowed(ctx, row.userId))) {
      const attempt = args.attemptId ? install.attempt : undefined;
      if (!attempt) return { status: "access-ended" };
      const queued =
        attempt.cleanupQueuedAt === undefined &&
        (await queueOrphanCleanup(ctx, install, attempt.connectedAccountId, attempt.id, row.userId));
      const closed = failClosed(
        row,
        install,
        attempt.connectedAccountId,
        attempt.baselineAccountId,
        attempt.id,
        now,
      );
      await patchInstall(
        ctx,
        row,
        {
          ...closed.install,
          attempt: {
            ...attempt,
            usedAt: attempt.usedAt ?? now,
            ...(queued ? { cleanupQueuedAt: now } : {}),
          },
        },
        closed.extra,
      );
      return { status: "access-ended" };
    }
    const previous = install.connectedAccountId;
    const account = args.connectedAccountId ?? previous;
    // The row is usable only once its session is pinned to `account`
    // (state.isComposioReady); the pin is created off this transaction.
    const pinned = account !== undefined && install.pinnedAccountId === account;
    const signedInWith = args.attemptId
      ? install.attempt?.authConfigId
      : account === previous
        ? install.accountAuthConfigId
        : undefined;
    await patchInstall(
      ctx,
      row,
      {
        toolkit: install.toolkit,
        sessionId: install.sessionId,
        ...(install.linkSessionId ? { linkSessionId: install.linkSessionId } : {}),
        ...(install.linkAuthConfigId ? { linkAuthConfigId: install.linkAuthConfigId } : {}),
        connectedAccountId: account,
        ...(signedInWith ? { accountAuthConfigId: signedInWith } : {}),
        ...(pinned ? { pinnedAccountId: account } : {}),
        status: "connected",
        lastCheckedAt: now,
      },
      {
        lastConnectedAt: now,
        lastError: undefined,
        authExpiredAt: undefined,
      },
    );
    if (account !== undefined && !pinned) await queuePin(ctx, row._id, account);
    if (account !== undefined && !row.integrationId) {
      await queueAccountNames(ctx, row.userId, [{ serverId: row._id, connectedAccountId: account }]);
    }
    const replaced =
      previous && args.connectedAccountId && previous !== args.connectedAccountId
        ? previous
        : null;
    // The reconnect's old account is dead weight: queued for deletion here,
    // in the commit's own transaction, never from callback input.
    if (replaced) await enqueueProviderCleanup(ctx, row.userId, [{ kind: "account", providerId: replaced }]);
    return { status: "connected", replaced };
  },
});

/** A failed attempt: keep the row, say why, and queue its provider account
 * for deletion. Only the attempt that failed is touched, so a late failure
 * can't clear a newer connect the user started. */
export const markError = internalMutation({
  args: { serverId: v.id("mcpServers"), attemptId: v.string(), error: v.string() },
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.serverId);
    const install = currentInstall(row);
    if (!row || !install) return null;
    const { attempt: failed, ...kept } = install;
    if (failed?.id !== args.attemptId) return null;
    // A working connection stays working: a failed reconnect attempt
    // doesn't take it down.
    if (install.status === "connected") await patchInstall(ctx, row, kept);
    else await patchInstall(ctx, row, { ...kept, status: "error", error: args.error }, { lastError: args.error });
    await queueOrphanCleanup(ctx, kept, failed.connectedAccountId, failed.id, row.userId);
    return null;
  },
});

export const deleteRow = internalMutation({
  args: { serverId: v.id("mcpServers") },
  handler: async (ctx, { serverId }) => {
    if (await ctx.db.get(serverId)) await ctx.db.delete(serverId);
    return null;
  },
});
