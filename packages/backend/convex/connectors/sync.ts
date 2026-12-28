import { v } from "convex/values";

import { internal } from "../_generated/api";
import {
  type ActionCtx,
  internalAction,
  internalMutation,
  internalQuery,
  type MutationCtx,
} from "../_generated/server";
import { CURATED_TOOLKITS, curatedToolkit } from "./catalog";
import { categoriesOf, isKnownTag } from "./categories";
import {
  composioApiKey,
  createComposioClient,
  type ComposioClient,
  type ComposioToolkit,
} from "./composioApi";
import { isOffered } from "./offered";
import { action } from "../membership/guard";

// Keeps our copy of Composio's catalog (`composioToolkits` and
// `composioShelves`) fresh. Runs daily from crons.ts, and when the page opens
// with a stale or empty copy.

const STALE_AFTER_MS = 24 * 60 * 60 * 1000;
/** A save that hasn't finished by now died, and another may start. */
const SAVE_TIME_LIMIT_MS = 15 * 60 * 1000;
/** Apps in one request to Composio, which allows 1,000. */
const APPS_PER_REQUEST = 500;
/** Stops a cursor that never ends. */
const MAX_REQUESTS = 40;
/** Apps saved or removed in one transaction. */
const APPS_PER_WRITE = 100;

/** The shelf with every offered app on it. */
export const ALL_APPS = "all";

const toolkitValidator = v.object({
  slug: v.string(),
  name: v.string(),
  description: v.string(),
  logoUrl: v.optional(v.string()),
  categories: v.array(v.string()),
  tags: v.array(v.string()),
  noAuth: v.boolean(),
  managedAuth: v.boolean(),
  signIn: v.optional(v.string()),
  needsOwnApp: v.boolean(),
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

/** Put an app at `rank` on exactly these shelves. */
async function shelve(ctx: MutationCtx, slug: string, shelves: readonly string[], rank: number) {
  const missing = new Set(shelves);
  const placed = await ctx.db
    .query("composioShelves")
    .withIndex("by_slug", (q) => q.eq("slug", slug))
    .collect();
  for (const row of placed) {
    if (!missing.delete(row.shelf)) await ctx.db.delete(row._id);
    else if (row.rank !== rank) await ctx.db.patch(row._id, { rank });
  }
  for (const shelf of missing) await ctx.db.insert("composioShelves", { shelf, rank, slug });
}

/** Save these apps. `firstRank` is the first one's place in the whole catalog;
 *  without it they stay where they were. */
export const upsertToolkits = internalMutation({
  args: { toolkits: v.array(toolkitValidator), firstRank: v.optional(v.number()) },
  handler: async (ctx, { toolkits, firstRank }) => {
    const syncedAt = Date.now();
    for (const [index, { tags, ...toolkit }] of toolkits.entries()) {
      const offered = isOffered(toolkit);
      const existing = await ctx.db
        .query("composioToolkits")
        .withIndex("by_slug", (q) => q.eq("slug", toolkit.slug))
        .unique();
      // Named so that a value Composio no longer gives is cleared.
      const fields = { ...toolkit, logoUrl: toolkit.logoUrl, signIn: toolkit.signIn, offered, syncedAt };
      if (existing) await ctx.db.patch(existing._id, fields);
      else await ctx.db.insert("composioToolkits", fields);
      if (firstRank === undefined) continue;
      await shelve(ctx, toolkit.slug, offered ? [ALL_APPS, ...categoriesOf(tags)] : [], firstRank + index);
    }
    return null;
  },
});

/** Remove apps that Composio no longer lists, a few at a time. Returns whether
 *  there may be more. */
export const removeGone = internalMutation({
  args: { savedBefore: v.number() },
  handler: async (ctx, { savedBefore }): Promise<boolean> => {
    const rows = await ctx.db
      .query("composioToolkits")
      .withIndex("by_syncedAt", (q) => q.lt("syncedAt", savedBefore))
      .take(APPS_PER_WRITE + CURATED_TOOLKITS.length);
    // Ours keep the last name and logo we had.
    const gone = rows.filter(({ slug }) => !curatedToolkit(slug));
    for (const row of gone) {
      await shelve(ctx, row.slug, [], 0);
      await ctx.db.delete(row._id);
    }
    return gone.length >= APPS_PER_WRITE;
  },
});

/** Take the one turn to save the catalog. Null when somebody else has it, or
 *  when `onlyIfStale` and it was saved within a day. */
export const startSave = internalMutation({
  args: { onlyIfStale: v.boolean() },
  handler: async (ctx, { onlyIfStale }): Promise<number | null> => {
    const now = Date.now();
    const last = await ctx.db.query("composioCatalogSync").first();
    if (last && last.finishedAt === undefined && now - last.startedAt < SAVE_TIME_LIMIT_MS) return null;
    if (onlyIfStale && last?.finishedAt !== undefined && now - last.finishedAt < STALE_AFTER_MS) return null;
    if (last) await ctx.db.replace(last._id, { startedAt: now });
    else await ctx.db.insert("composioCatalogSync", { startedAt: now });
    return now;
  },
});

export const finishSave = internalMutation({
  args: { startedAt: v.number() },
  handler: async (ctx, { startedAt }): Promise<null> => {
    const last = await ctx.db.query("composioCatalogSync").first();
    if (last?.startedAt === startedAt) await ctx.db.patch(last._id, { finishedAt: Date.now() });
    return null;
  },
});

const saved = ({
  slug,
  name,
  description,
  logoUrl,
  categories,
  tags,
  noAuth,
  managedAuth,
  signIn,
  needsOwnApp,
}: ComposioToolkit) => ({
  slug,
  name,
  description,
  logoUrl,
  categories,
  tags,
  noAuth,
  managedAuth,
  signIn,
  needsOwnApp,
});

/** Every app Composio has, most used first. Throws rather than return part. */
async function wholeCatalog(client: ComposioClient): Promise<ComposioToolkit[]> {
  const bySlug = new Map<string, ComposioToolkit>();
  let cursor: string | undefined;
  for (let request = 0; request < MAX_REQUESTS; request += 1) {
    const { toolkits, nextCursor } = await client.listToolkits({ limit: APPS_PER_REQUEST, cursor });
    for (const toolkit of toolkits) if (!bySlug.has(toolkit.slug)) bySlug.set(toolkit.slug, toolkit);
    if (!nextCursor) {
      if (bySlug.size === 0) throw new Error("Composio listed no apps.");
      return [...bySlug.values()];
    }
    cursor = nextCursor;
  }
  throw new Error("Composio's list of apps didn't end.");
}

/** Fetch the apps on our own list one by one, for their names and logos.
 *  Returns how many Composio answered for. */
async function syncCurated(ctx: ActionCtx, client: ComposioClient): Promise<number> {
  const results = await Promise.allSettled(CURATED_TOOLKITS.map(({ slug }) => client.getToolkit(slug)));
  const toolkits = results
    .map((r) => (r.status === "fulfilled" ? r.value : null))
    .filter((t): t is ComposioToolkit => t !== null)
    .map(saved);
  if (toolkits.length > 0) await ctx.runMutation(internal.connectors.sync.upsertToolkits, { toolkits });
  return toolkits.length;
}

/**
 * Save the whole catalog. A request that fails leaves the copy we had: nothing
 * is written before Composio has listed every app, and only then do apps
 * missing from that list go.
 */
async function saveCatalog(
  ctx: ActionCtx,
  client: ComposioClient,
  { onlyIfStale }: { onlyIfStale: boolean },
): Promise<{ synced: number }> {
  const startedAt: number | null = await ctx.runMutation(internal.connectors.sync.startSave, { onlyIfStale });
  if (startedAt === null) return { synced: 0 };
  let toolkits: ComposioToolkit[];
  try {
    toolkits = await wholeCatalog(client);
  } catch (error) {
    console.warn("[connectors] couldn't list Composio's apps:", error instanceof Error ? error.message : error);
    return { synced: 0 };
  }
  const unknown = new Set(toolkits.flatMap(({ tags }) => tags.filter((tag) => !isKnownTag(tag))));
  if (unknown.size > 0) {
    console.warn("[connectors] tags with no category in categories.ts:", [...unknown].slice(0, 20).join(", "));
  }
  for (let first = 0; first < toolkits.length; first += APPS_PER_WRITE) {
    await ctx.runMutation(internal.connectors.sync.upsertToolkits, {
      toolkits: toolkits.slice(first, first + APPS_PER_WRITE).map(saved),
      firstRank: first,
    });
  }
  while (await ctx.runMutation(internal.connectors.sync.removeGone, { savedBefore: startedAt })) {
    // One batch at a time.
  }
  await ctx.runMutation(internal.connectors.sync.finishSave, { startedAt });
  return { synced: toolkits.length };
}

export const syncCatalog = internalAction({
  args: {},
  handler: async (ctx): Promise<{ synced: number }> => {
    const key = composioApiKey();
    return key ? saveCatalog(ctx, createComposioClient(key), { onlyIfStale: false }) : { synced: 0 };
  },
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
    const key = composioApiKey();
    if (!identity || !key) return null;
    const taken: boolean = await ctx.runMutation(internal.connectors.quota.take, {
      userId: identity.subject,
      kind: "refresh",
    });
    // Nobody clicked anything, and a refresh moments ago already did this.
    if (!taken) return null;
    await ctx.runMutation(internal.connectors.rows.queueUnpinnedForUser, {
      userId: identity.subject,
    });
    const client = createComposioClient(key);
    const oldest: number = await ctx.runQuery(
      internal.connectors.sync.oldestSync,
      {},
    );
    const stale = Date.now() - oldest >= STALE_AFTER_MS;
    // No answer for our own apps means none for the rest right now.
    if (stale && (await syncCurated(ctx, client)) === 0) return null;
    await saveCatalog(ctx, client, { onlyIfStale: true });
    return null;
  },
});
