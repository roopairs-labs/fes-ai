import { v } from "convex/values";

import { internalMutation, type MutationCtx } from "../_generated/server";
import { currentInstall } from "./rows";

// Applying verified Composio webhook events. Composio delivers at least
// once, so each webhook id is recorded in the same transaction that applies
// it, and a repeat is a no-op.

const EXPIRED = "composio.connected_account.expired";
const KEEP_IDS_MS = 24 * 60 * 60 * 1000;
const SWEEP_BATCH = 500;

/** Apply one verified event. Returns false when the id was already applied. */
export const applyEvent = internalMutation({
  args: {
    webhookId: v.string(),
    type: v.string(),
    connectedAccountId: v.union(v.string(), v.null()),
  },
  handler: async (ctx, args): Promise<boolean> => {
    const seen = await ctx.db
      .query("composioWebhookEvents")
      .withIndex("by_webhookId", (q) => q.eq("webhookId", args.webhookId))
      .first();
    if (seen) return false;
    await ctx.db.insert("composioWebhookEvents", {
      webhookId: args.webhookId,
      receivedAt: Date.now(),
    });
    if (args.type === EXPIRED && args.connectedAccountId) {
      await markNeedsReconnect(ctx, args.connectedAccountId);
    }
    return true;
  },
});

/** Expiry: every row on that account needs a reconnect. Rows already marked
 * are left as they are, so applying it twice writes once. */
async function markNeedsReconnect(ctx: MutationCtx, connectedAccountId: string) {
  const rows = await ctx.db
    .query("mcpServers")
    .withIndex("by_composio_connectedAccountId", (q) =>
      q.eq("composio.connectedAccountId", connectedAccountId),
    )
    .take(20);
  const now = Date.now();
  for (const row of rows) {
    const install = currentInstall(row);
    if (!install || install.status === "needs_reconnect") continue;
    await ctx.db.patch(row._id, {
      composio: { ...install, status: "needs_reconnect", lastCheckedAt: now },
      authExpiredAt: row.authExpiredAt ?? now,
      lastError: "The sign-in expired. Reconnect to keep using this.",
      updatedAt: now,
    });
  }
}

/** Drop webhook ids older than a day, a batch at a time. */
export const sweepProcessed = internalMutation({
  args: {},
  handler: async (ctx) => {
    const stale = await ctx.db
      .query("composioWebhookEvents")
      .withIndex("by_receivedAt", (q) => q.lt("receivedAt", Date.now() - KEEP_IDS_MS))
      .take(SWEEP_BATCH);
    for (const event of stale) await ctx.db.delete(event._id);
    return null;
  },
});
