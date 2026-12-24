import { v } from "convex/values";

import { internal } from "../_generated/api";
import type { Doc } from "../_generated/dataModel";
import { internalMutation, internalQuery } from "../_generated/server";
import { composioStatus, isLegacyComposio, needsPin } from "./state";
import type { ComposioInstall } from "./validators";

// One-time move of pre-sessions Composio installs to the v3.1 shape. Run once
// per deployment after deploying this code:
//
//   npx convex run connectors/migrate:legacyRows
//
// For each install of a Composio store listing it:
// - rewrites `composio` from `{ connected, connectedAccountId }` to
//   `{ toolkit, status, connectedAccountId }`,
// - marks no-auth installs (which had no `composio` field) as connectors, and
// - strips the stored copy of the org key (`x-api-key`); runtime now injects
//   it from COMPOSIO_API_KEY (inference/mcpResolve.ts).
// Their old v3 MCP URL keeps working until the user reconnects, which moves
// the row onto a session. Idempotent: migrated rows are skipped.
// Once it has run everywhere, drop legacyComposioInstallValidator from schema.

const BATCH = 100;

/** The migrated row fields, or null when the row needs nothing. */
export function migratedFields(
  row: Doc<"mcpServers">,
  listingSlug: string | undefined,
): Pick<Doc<"mcpServers">, "composio" | "headers"> | null {
  const legacy = row.composio && isLegacyComposio(row.composio);
  const keyOnlyInstall = !row.composio && listingSlug !== undefined;
  if (!legacy && !keyOnlyInstall) return null;

  let composio: ComposioInstall;
  if (row.composio && isLegacyComposio(row.composio)) {
    composio = listingSlug
      ? {
          toolkit: listingSlug,
          status: row.composio.connected ? "connected" : "pending",
          connectedAccountId: row.composio.connectedAccountId,
        }
      : {
          // The listing is gone, so there's no toolkit to reconnect to.
          toolkit: "unknown",
          status: "needs_reconnect",
          connectedAccountId: row.composio.connectedAccountId,
        };
  } else {
    composio = { toolkit: listingSlug!, status: "connected" };
  }
  return {
    composio,
    headers: (row.headers ?? []).filter(
      (h) => h.key.toLowerCase() !== "x-api-key",
    ),
  };
}

export const legacyRows = internalMutation({
  args: { cursor: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, args): Promise<{ migrated: number; done: boolean }> => {
    const page = await ctx.db
      .query("mcpServers")
      .paginate({ cursor: args.cursor ?? null, numItems: BATCH });
    let migrated = 0;
    for (const row of page.page) {
      const listing = row.integrationId
        ? await ctx.db.get(row.integrationId)
        : null;
      const fields = migratedFields(row, listing?.composio?.slug);
      if (!fields) continue;
      await ctx.db.patch(row._id, { ...fields, updatedAt: Date.now() });
      migrated += 1;
    }
    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.connectors.migrate.legacyRows, {
        cursor: page.continueCursor,
      });
    }
    return { migrated, done: page.isDone };
  },
});

// One-time pinning of sessions created before connectors were pinned to
// their committed account (flow.pinSession). Run once per deployment after
// deploying that change, after legacyRows:
//
//   npx convex run connectors/migrate:pinSessions
//
// Until a row is pinned, state.isComposioReady keeps it out of chat and
// bindings (fail closed). Settings also re-queues a user's unpinned rows on
// open (sync.refreshIfStale), so this only speeds that up. Idempotent:
// pinned rows are skipped and pinSession compares and sets.
export const pinSessions = internalMutation({
  args: { cursor: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, args): Promise<{ queued: number; done: boolean }> => {
    const page = await ctx.db
      .query("mcpServers")
      .paginate({ cursor: args.cursor ?? null, numItems: BATCH });
    let queued = 0;
    for (const row of page.page) {
      const install = row.composio;
      if (!install || isLegacyComposio(install) || !install.connectedAccountId) continue;
      if (!needsPin(install)) continue;
      // Spread out so a big deployment doesn't burst Composio's rate limit.
      await ctx.scheduler.runAfter(queued * 200, internal.connectors.flow.pinSession, {
        serverId: row._id,
        connectedAccountId: install.connectedAccountId,
      });
      queued += 1;
    }
    if (!page.isDone) {
      await ctx.scheduler.runAfter(BATCH * 200, internal.connectors.migrate.pinSessions, {
        cursor: page.continueCursor,
      });
    }
    return { queued, done: page.isDone };
  },
});

/** Most documents health() reads from each table. */
const HEALTH_SCAN_LIMIT = 5000;

/**
 * Aggregate-only connector health for operators, with no ids, names or
 * account data:
 *
 *   npx convex run connectors/migrate:health
 *
 * Counts Composio connector rows by status, connected rows still waiting
 * for a pinned session, and provider cleanups pending or failed (unconfirmed
 * revokes counted separately). `truncated` is true when a table had more
 * than HEALTH_SCAN_LIMIT documents and the counts are a lower bound.
 */
export const health = internalQuery({
  args: {},
  handler: async (ctx) => {
    const rows = await ctx.db.query("mcpServers").take(HEALTH_SCAN_LIMIT + 1);
    const cleanups = await ctx.db.query("composioCleanup").take(HEALTH_SCAN_LIMIT + 1);
    const connectors: Record<string, number> = {};
    let unpinned = 0;
    for (const row of rows.slice(0, HEALTH_SCAN_LIMIT)) {
      if (!row.composio) continue;
      const status = composioStatus(row.composio);
      connectors[status] = (connectors[status] ?? 0) + 1;
      if (needsPin(row.composio)) unpinned += 1;
    }
    // failed: every entry with failedAt (a delete that failed after a
    // confirmed revoke included). revokeUnconfirmed: failed revokes with no
    // confirmation. revokeConfirmed: confirmed revokes, failed or not.
    const cleanup = { pending: 0, failed: 0, revokeUnconfirmed: 0, revokeConfirmed: 0 };
    for (const entry of cleanups.slice(0, HEALTH_SCAN_LIMIT)) {
      const confirmed = entry.revokeConfirmedAt !== undefined;
      if (confirmed) cleanup.revokeConfirmed += 1;
      if (entry.failedAt !== undefined) {
        cleanup.failed += 1;
        if (entry.revoke === true && !confirmed) cleanup.revokeUnconfirmed += 1;
      } else if (entry.deletedAt === undefined) {
        cleanup.pending += 1;
      }
    }
    return {
      connectors,
      connectorTotal: Object.values(connectors).reduce((a, b) => a + b, 0),
      unpinned,
      cleanup,
      truncated: rows.length > HEALTH_SCAN_LIMIT || cleanups.length > HEALTH_SCAN_LIMIT,
    };
  },
});

/**
 * Listing auth configs that may lack Composio's Tool Router flag:
 *
 *   npx convex run connectors/migrate:listingAuthConfigHealth
 *
 * Counts only, no Composio call. `mayLackFlag` counts Composio store
 * listings whose auth config was created before composio.ts set
 * `is_enabled_for_tool_router` (no `toolRouterFlag` marker). Turning the flag
 * on for those is a write to Composio (PATCH /api/v3.1/auth_configs/{id}),
 * left to an operator. `truncated` is true when there were more than
 * HEALTH_SCAN_LIMIT listings and the counts are a lower bound.
 */
export const listingAuthConfigHealth = internalQuery({
  args: {},
  handler: async (ctx) => {
    const listings = await ctx.db.query("integrations").take(HEALTH_SCAN_LIMIT + 1);
    let composioListings = 0;
    let flagged = 0;
    let mayLackFlag = 0;
    for (const listing of listings.slice(0, HEALTH_SCAN_LIMIT)) {
      if (!listing.composio) continue;
      composioListings += 1;
      if (listing.composio.toolRouterFlag === true) flagged += 1;
      else mayLackFlag += 1;
    }
    return {
      composioListings,
      flagged,
      mayLackFlag,
      truncated: listings.length > HEALTH_SCAN_LIMIT,
    };
  },
});
