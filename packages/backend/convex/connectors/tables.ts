import { defineTable } from "convex/server";
import { v } from "convex/values";

import { composioToolkitFields, connectorRequestValidator } from "./validators";

export const connectorTables = {
  // Composio's whole catalog, saved once a day by connectors/sync.ts, so
  // browsing and searching it ask Composio nothing. The page falls back to the
  // names in connectors/catalog.ts for the apps on our own list.
  composioToolkits: defineTable(composioToolkitFields)
    .index("by_slug", ["slug"])
    .index("by_syncedAt", ["syncedAt"])
    .searchIndex("search_name", { searchField: "name", filterFields: ["offered"] })
    .searchIndex("search_description", { searchField: "description", filterFields: ["offered"] }),
  // Where each offered app stands, most used first: one row for the whole
  // catalog ("all") and one for each category it is in (categories.ts).
  composioShelves: defineTable({
    shelf: v.string(),
    rank: v.number(),
    slug: v.string(),
  })
    .index("by_shelf_and_rank", ["shelf", "rank"])
    .index("by_slug", ["slug"]),
  // The last time the catalog was saved. One row.
  composioCatalogSync: defineTable({
    startedAt: v.number(),
    finishedAt: v.optional(v.number()),
  }),
  // The auth config we made for each app in connectors/appAccess.ts, and the
  // permissions it asks for. One row for each app, replaced when they change
  // (connectors/authConfigs.ts).
  composioAuthConfigs: defineTable({
    toolkit: v.string(),
    scopes: v.string(),
    /** Missing when Composio refused to make it. */
    authConfigId: v.optional(v.string()),
    /** When someone first finished signing in with it. */
    provenAt: v.optional(v.number()),
    /** When Composio last refused it, until it takes it again. */
    refusedAt: v.optional(v.number()),
    createdAt: v.number(),
  }).index("by_toolkit", ["toolkit"]),
  // How many requests each person has sent Composio in their current minute
  // (connectors/quota.ts). One row for each kind of request, used again.
  connectorQuota: defineTable({
    userId: v.string(),
    kind: connectorRequestValidator,
    start: v.number(),
    count: v.number(),
  }).index("by_userId_and_kind", ["userId", "kind"]),
  // Webhook ids already applied, so a redelivery is acknowledged and
  // ignored. Swept after a day by connectors/webhooks.ts; signatures older
  // than five minutes are rejected anyway.
  composioWebhookEvents: defineTable({
    webhookId: v.string(),
    receivedAt: v.number(),
  })
    .index("by_webhookId", ["webhookId"])
    .index("by_receivedAt", ["receivedAt"]),
  // Composio accounts and sessions waiting to be deleted (disconnect, store
  // uninstall, replaced or refused sessions and accounts). Written in the
  // same transaction as the change that orphaned them; run and retried by
  // connectors/flow.ts runProviderCleanup. An entry leaves only once its
  // delete succeeds, 404s or finds the id in use again; one that outlasted
  // the retries keeps `failedAt` and `lastError`.
  composioCleanup: defineTable({
    kind: v.union(v.literal("account"), v.literal("session")),
    providerId: v.string(),
    userId: v.string(),
    // The connector row it came from (gone by now), so a later
    // disconnect({ revoke: true }) can upgrade the committed account's entry,
    // and the toolkit and name Settings shows the revoke status under.
    serverId: v.optional(v.id("mcpServers")),
    committed: v.optional(v.boolean()),
    toolkit: v.optional(v.string()),
    name: v.optional(v.string()),
    // Revoke the grant at the provider (POST .../revoke) before deleting.
    revoke: v.optional(v.boolean()),
    // Revoke entries only, kept in step wherever the entry changes, so
    // Settings reads unresolved revokes apart from confirmed ones: pending
    // (queued or in flight), partial or removed (Composio confirmed; see
    // state.isFullRevoke), failed (never confirmed).
    revokeState: v.optional(
      v.union(v.literal("pending"), v.literal("partial"), v.literal("failed"), v.literal("removed")),
    ),
    // Set only when Composio answered 200 to the revoke request itself.
    revokeConfirmedAt: v.optional(v.number()),
    revokedTokens: v.optional(v.array(v.string())),
    // The account is deleted at Composio (or answered 404). Without
    // revokeConfirmedAt it can no longer be revoked through Composio.
    deletedAt: v.optional(v.number()),
    attempts: v.number(),
    createdAt: v.number(),
    // When the next run is due; cleared once settled for good. The sweeper
    // re-kicks entries overdue with no live lease.
    nextAttemptAt: v.optional(v.number()),
    leaseUntil: v.optional(v.number()),
    // Bumped by every claim; a run may settle only while it still matches.
    leaseSeq: v.optional(v.number()),
    failedAt: v.optional(v.number()),
    lastError: v.optional(v.string()),
    // The user hid a settled revoke status in Settings (record kept).
    dismissedAt: v.optional(v.number()),
    // The person's seat ended, so nobody is left to try again by hand: this
    // one is retried for about a day (rows.SEAT_ENDED_RETRY_DELAYS_MS).
    seatEnded: v.optional(v.boolean()),
    // A confirmed revoke is kept this long so Settings can say so, then purged.
    purgeAfter: v.optional(v.number()),
  })
    .index("by_providerId", ["providerId"])
    .index("by_serverId", ["serverId"])
    // Settings: a user's undismissed revokes by state, newest first.
    .index("by_user_revoke_state", ["userId", "dismissedAt", "revokeState"])
    .index("by_nextAttemptAt", ["nextAttemptAt"])
    .index("by_purgeAfter", ["purgeAfter"]),
  // Sign-ins to apps we connect to directly, whose connection ended with the
  // person's seat. Kept, still encrypted, only until the app has been asked to
  // revoke them (connectors/signInRevoke.ts).
  endedSignIns: defineTable({
    /** Whose it was. Rows from before this was kept have none. */
    userId: v.optional(v.string()),
    serverUrl: v.string(),
    clientId: v.string(),
    clientSecretCipher: v.optional(v.string()),
    tokenEndpoint: v.string(),
    accessTokenCipher: v.optional(v.string()),
    refreshTokenCipher: v.optional(v.string()),
    attempts: v.number(),
    nextAttemptAt: v.number(),
    createdAt: v.number(),
  }).index("by_nextAttemptAt", ["nextAttemptAt"]),
};
