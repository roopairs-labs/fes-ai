import { v } from "convex/values";

import { internal } from "../_generated/api";
import {
  type ActionCtx,
  internalAction,
  internalMutation,
  internalQuery,
} from "../_generated/server";
import { CURATED_TOOLKITS } from "./catalog";
import {
  composioApiKey,
  createComposioClient,
  type ComposioToolkit,
} from "./composioApi";
import { action } from "../membership/guard";

// Keeps `composioToolkits` (names, logos, categories) fresh for the curated
// list. Runs daily from crons.ts, and on demand when Settings opens with a
// stale or empty cache.

const STALE_AFTER_MS = 24 * 60 * 60 * 1000;

const toolkitValidator = v.object({
  slug: v.string(),
  name: v.string(),
  description: v.string(),
  logoUrl: v.optional(v.string()),
  categories: v.array(v.string()),
  noAuth: v.boolean(),
  managedAuth: v.boolean(),
});

export const getCached = internalQuery({
  args: { slug: v.string() },
  handler: async (ctx, { slug }) =>
    ctx.db
      .query("composioToolkits")
      .withIndex("by_slug", (q) => q.eq("slug", slug))
      .unique(),
});

/** Oldest sync time across the curated list; 0 when any is missing. */
export const oldestSync = internalQuery({
  args: {},
  handler: async (ctx): Promise<number> => {
    let oldest = Number.POSITIVE_INFINITY;
    for (const { slug } of CURATED_TOOLKITS) {
      const row = await ctx.db
        .query("composioToolkits")
        .withIndex("by_slug", (q) => q.eq("slug", slug))
        .unique();
      if (!row) return 0;
      oldest = Math.min(oldest, row.syncedAt);
    }
    return oldest;
  },
});

export const upsertToolkits = internalMutation({
  args: { toolkits: v.array(toolkitValidator) },
  handler: async (ctx, { toolkits }) => {
    const syncedAt = Date.now();
    for (const toolkit of toolkits) {
      const existing = await ctx.db
        .query("composioToolkits")
        .withIndex("by_slug", (q) => q.eq("slug", toolkit.slug))
        .unique();
      if (existing) await ctx.db.patch(existing._id, { ...toolkit, syncedAt });
      else await ctx.db.insert("composioToolkits", { ...toolkit, syncedAt });
    }
    return null;
  },
});

/** Fetch each curated toolkit from GET /api/v3.1/toolkits/{slug}. */
async function runSync(ctx: ActionCtx): Promise<{ synced: number }> {
  const key = composioApiKey();
  if (!key) return { synced: 0 };
  const client = createComposioClient(key);
  const results = await Promise.allSettled(
    CURATED_TOOLKITS.map(({ slug }) => client.getToolkit(slug)),
  );
  const toolkits = results
    .map((r) => (r.status === "fulfilled" ? r.value : null))
    .filter((t): t is ComposioToolkit => t !== null)
    .map(({ slug, name, description, logoUrl, categories, noAuth, managedAuth }) => ({
      slug,
      name,
      description,
      logoUrl,
      categories,
      noAuth,
      managedAuth,
    }));
  if (toolkits.length > 0) {
    await ctx.runMutation(internal.connectors.sync.upsertToolkits, {
      toolkits,
    });
  }
  return { synced: toolkits.length };
}

export const syncCatalog = internalAction({
  args: {},
  handler: async (ctx): Promise<{ synced: number }> => runSync(ctx),
});

/**
 * Settings calls this on open; it only reaches Composio when stale. It also
 * queues pinning for the caller's connected rows whose session isn't pinned
 * to their committed account yet (rows connected before pinning existed, or
 * a pin that ran out of retries), so those come back on the next visit.
 */
export const refreshIfStale = action({
  args: {},
  handler: async (ctx): Promise<null> => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity || !composioApiKey()) return null;
    const taken: boolean = await ctx.runMutation(internal.connectors.quota.take, {
      userId: identity.subject,
      kind: "refresh",
    });
    // Nobody clicked anything, and a refresh moments ago already did this.
    if (!taken) return null;
    await ctx.runMutation(internal.connectors.rows.queueUnpinnedForUser, {
      userId: identity.subject,
    });
    const oldest: number = await ctx.runQuery(
      internal.connectors.sync.oldestSync,
      {},
    );
    if (Date.now() - oldest < STALE_AFTER_MS) return null;
    await runSync(ctx);
    return null;
  },
});
