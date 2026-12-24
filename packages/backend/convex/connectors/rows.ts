import { v } from "convex/values";

import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import {
  internalMutation,
  internalQuery,
  type MutationCtx,
  type QueryCtx,
} from "../_generated/server";
import { assertStillAllowed, isStillAllowed } from "../membership/guard";
import { curatedToolkit } from "./catalog";
import { COMPOSIO_API_BASE } from "./composioApi";
import { isLegacyComposio } from "./state";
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
export const findAttemptRow = internalQuery({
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
    return row && attempt ? { serverId: row._id, name: row.name, attemptId: attempt.id } : null;
  },
});

export const getRow = internalQuery({
  args: { serverId: v.id("mcpServers") },
  handler: async (ctx, { serverId }) => ctx.db.get(serverId),
});

/** Create (or find) the user's row for a toolkit picked in Settings. */
export const ensureConnectorRow = internalMutation({
  args: { userId: v.string(), toolkit: v.string(), name: v.string() },
  handler: async (ctx, args): Promise<Id<"mcpServers">> => {
    await assertStillAllowed(ctx, args.userId);
    const existing = await findConnectorRow(ctx, args.userId, args.toolkit);
    if (existing) return existing._id;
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
  authConfigId?: string;
  tools?: string[];
  noAuth: boolean;
};

/**
 * Everything a connect needs to know about a row: the toolkit, the session
 * to reuse, and the session config (a store listing's auth config and tool
 * list, or the curated list's tools).
 */
export const connectConfig = internalQuery({
  args: { serverId: v.id("mcpServers"), userId: v.string() },
  handler: async (ctx, { serverId, userId }): Promise<ConnectConfig | null> => {
    const row = await ctx.db.get(serverId);
    const install = currentInstall(row);
    if (!row || !install || row.userId !== userId) return null;
    const listing = row.integrationId
      ? await ctx.db.get(row.integrationId)
      : null;
    const cached = await ctx.db
      .query("composioToolkits")
      .withIndex("by_slug", (q) => q.eq("slug", install.toolkit))
      .unique();
    const listingTools = listing?.tools?.map((t) => t.name);
    return {
      toolkit: install.toolkit,
      sessionId: install.sessionId,
      authConfigId: listing?.composio?.authConfigId,
      tools: listingTools?.length
        ? listingTools
        : curatedToolkit(install.toolkit)?.tools,
      noAuth: listing?.composio?.noAuth === true || cached?.noAuth === true,
    };
  },
});

export const setSession = internalMutation({
  args: {
    serverId: v.id("mcpServers"),
    sessionId: v.string(),
    mcpUrl: v.string(),
  },
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.serverId);
    const install = currentInstall(row);
    if (!row || !install) return null;
    await assertStillAllowed(ctx, row.userId);
    await patchInstall(
      ctx,
      row,
      { ...install, sessionId: args.sessionId },
      { url: args.mcpUrl },
    );
    return null;
  },
});

export const setAttempt = internalMutation({
  args: { serverId: v.id("mcpServers"), attempt: connectAttemptValidator },
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.serverId);
    const install = currentInstall(row);
    if (!row || !install) return null;
    await assertStillAllowed(ctx, row.userId);
    // The baseline is read here, server-side, never taken from the caller.
    const { baselineAccountId: _ignored, ...attempt } = args.attempt;
    await patchInstall(ctx, row, {
      ...install,
      attempt: {
        ...attempt,
        ...(install.connectedAccountId ? { baselineAccountId: install.connectedAccountId } : {}),
      },
    });
    return null;
  },
});

/**
 * Queue best-effort deletion of the provider account a denied sign-in made.
 *
 * Composio sessions here are not pinned to an account, so at execution time
 * they pick the user's newest ACTIVE account for the toolkit. An account the
 * callback refused would otherwise stay active and could be picked up by the
 * row's session after a re-seat, invisible to disconnect. The account id
 * always comes from the attempt stored server-side, never from callback
 * input, and the row's committed account (or a newer attempt's) is never
 * queued. The delete runs in a scheduled internal action, off the public
 * request.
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
  await ctx.scheduler.runAfter(0, internal.connectors.flow.deleteOrphanedAccount, {
    connectedAccountId,
    userId,
  });
  return true;
}

/**
 * Whether a provider account is still in use anywhere, checked by the
 * cleanup worker right before each delete: the committed account of ANY
 * connector row (index lookup), or the account of an attempt that hasn't
 * been handed to cleanup (a live sign-in, or one spent and still
 * finishing). Attempt accounts are minted for the row owner's own session,
 * so only that owner's rows can hold such an attempt; there is no index on
 * the attempt, so it's a bounded scan of the owner's rows (by_user).
 */
export const orphanStillReferenced = internalQuery({
  args: { connectedAccountId: v.string(), userId: v.string() },
  handler: async (ctx, { connectedAccountId, userId }): Promise<boolean> => {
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
  },
});

/**
 * Fail closed after a refused reconnect. The Composio session is not pinned
 * to an account, so once a refused sign-in has activated another account at
 * Composio, the session could pick it before cleanup deletes it. A row that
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
 * Spend an attempt on its first callback, atomically.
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
  args: { serverId: v.id("mcpServers"), attemptId: v.string() },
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
      await patchInstall(ctx, row, { ...install, attempt: { ...attempt, usedAt: now } });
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
    await patchInstall(
      ctx,
      row,
      {
        toolkit: install.toolkit,
        sessionId: install.sessionId,
        connectedAccountId: args.connectedAccountId ?? previous,
        status: "connected",
        lastCheckedAt: now,
      },
      {
        lastConnectedAt: now,
        lastError: undefined,
        authExpiredAt: undefined,
      },
    );
    const replaced =
      previous && args.connectedAccountId && previous !== args.connectedAccountId
        ? previous
        : null;
    return { status: "connected", replaced };
  },
});

/** A failed attempt: keep the row, say why. Only the attempt that failed is
 * touched, so a late failure can't clear a newer connect the user started. */
export const markError = internalMutation({
  args: { serverId: v.id("mcpServers"), attemptId: v.string(), error: v.string() },
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.serverId);
    const install = currentInstall(row);
    if (!row || !install) return null;
    if (install.attempt?.id !== args.attemptId) return null;
    // A working connection stays working: a failed reconnect attempt
    // doesn't take it down.
    if (install.status === "connected") return null;
    await patchInstall(
      ctx,
      row,
      { ...install, status: "error", error: args.error, attempt: undefined },
      { lastError: args.error },
    );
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
