import { type Infer, v } from "convex/values";

// Stored shapes for Composio connectors. Only ids, status and the name of the
// signed-in account live in the database: provider tokens stay at Composio,
// and the org COMPOSIO_API_KEY is read from the deployment env at call time
// (see inference/mcpResolve.ts).

export const connectorStatusValidator = v.union(
  // Row exists, the hosted sign-in hasn't finished yet.
  v.literal("pending"),
  // Composio confirmed the connected account ACTIVE.
  v.literal("connected"),
  // It used to work and stopped (expiry webhook, revoked grant).
  v.literal("needs_reconnect"),
  // The last connect attempt failed outright.
  v.literal("error"),
);
export type ConnectorStatus = Infer<typeof connectorStatusValidator>;

/** What one person can ask Composio for, each counted on its own (quota.ts). */
export const connectorRequestValidator = v.union(
  v.literal("search"),
  // Start a sign-in, finish one, or open the page it came back to once more.
  v.literal("connect"),
  v.literal("finish"),
  v.literal("revisit"),
  // Settings asking again for the names and logos on our list.
  v.literal("refresh"),
);
export type ConnectorRequest = Infer<typeof connectorRequestValidator>;

/** One in-flight hosted sign-in, on the row of the user who started it. The
 * callback must match all of it, and only once: `usedAt` marks the first
 * callback that presented the id. */
export const connectAttemptValidator = v.object({
  id: v.string(),
  connectedAccountId: v.string(),
  startedAt: v.number(),
  usedAt: v.optional(v.number()),
  /** The row's committed account when this attempt started (set by
   *  rows.setAttempt). A refusal only fails the row closed while the row is
   *  still on that account, so a stale callback can't close a newer one. */
  baselineAccountId: v.optional(v.string()),
  /** The auth config it signs in with, when it is one of ours
   *  (authConfigs.ts). */
  authConfigId: v.optional(v.string()),
  /** Set once, when cleanup of this attempt's provider account is queued. */
  cleanupQueuedAt: v.optional(v.number()),
});
export type ConnectAttempt = Infer<typeof connectAttemptValidator>;

/** `mcpServers.composio`: a user's connection to one Composio toolkit. */
export const composioInstallValidator = v.object({
  toolkit: v.string(),
  status: connectorStatusValidator,
  // The user's v3.1 execution session for this toolkit; its MCP URL is the
  // row's `url`. Sign-in links come from a separate link session that is
  // never stored (flow.beginConnect).
  sessionId: v.optional(v.string()),
  connectedAccountId: v.optional(v.string()),
  /** The auth config of ours that account signed in with. */
  accountAuthConfigId: v.optional(v.string()),
  /** The account `sessionId` is pinned to (`connected_accounts`), set by
   *  rows.setPinnedSession. A row with a committed account is usable only
   *  while this equals `connectedAccountId` (state.isComposioReady). */
  pinnedAccountId: v.optional(v.string()),
  /** Who signed in, as Composio names them ("sam@example.com"). Null when it
   *  has no name for the account; absent until it was asked. */
  accountName: v.optional(v.union(v.string(), v.null())),
  /** The unpinned session sign-in links are minted from (flow.beginConnect).
   *  One per row, reused for every attempt, its MCP URL never stored;
   *  queued for deletion with the row (rows.removeRowWithProviderCleanup). */
  linkSessionId: v.optional(v.string()),
  /** The auth config that session signs people in with, when it is one of ours
   *  (authConfigs.ts). A link session from before it is replaced. */
  linkAuthConfigId: v.optional(v.string()),
  attempt: v.optional(connectAttemptValidator),
  lastCheckedAt: v.optional(v.number()),
  error: v.optional(v.string()),
});
export type ComposioInstall = Infer<typeof composioInstallValidator>;

/** The pre-sessions shape (v3 MCP servers). Kept only until
 * connectors/migrate.ts has run on a deployment; then drop it from schema. */
export const legacyComposioInstallValidator = v.object({
  connectedAccountId: v.optional(v.string()),
  connected: v.boolean(),
});
export type LegacyComposioInstall = Infer<
  typeof legacyComposioInstallValidator
>;

/** `composioToolkits`: cached catalog metadata for the Connectors page. */
export const composioToolkitFields = {
  slug: v.string(),
  name: v.string(),
  description: v.string(),
  logoUrl: v.optional(v.string()),
  categories: v.array(v.string()),
  noAuth: v.boolean(),
  managedAuth: v.boolean(),
  /** How people connect it, in plain words (offered.ts). */
  signIn: v.optional(v.string()),
  /** Nobody can connect it yet (composioApi.ts). */
  needsOwnApp: v.optional(v.boolean()),
  /** People can find and connect it (offered.ts). Missing on rows from before
   *  the whole catalog was saved. */
  offered: v.optional(v.boolean()),
  syncedAt: v.number(),
};
