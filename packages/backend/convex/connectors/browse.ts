import { paginationOptsValidator } from "convex/server";
import { ConvexError, v } from "convex/values";

import type { Doc } from "../_generated/dataModel";
import { internalQuery, type QueryCtx } from "../_generated/server";
import { CATALOG_CATEGORIES } from "./categories";
import type { ComposioToolkit } from "./composioApi";
import { ALL_APPS } from "./sync";
import { query } from "../membership/guard";

// Composio's catalog as people browse it, from our own copy (sync.ts).

/** The most apps one page can ask for. */
const MAX_PAGE = 60;
const MAX_FOUND = 60;
/** Read before sorting, so a well-known app isn't lost among apps that only
 *  share a word with it. */
const MAX_MATCHES = 200;

export type ConnectorCard = {
  slug: string;
  name: string;
  description: string;
  logoUrl: string | null;
  categories: string[];
  /** How people connect it, in plain words (offered.ts). */
  signIn?: string;
  /** Its sign-in asks for more than its card says (authConfigs.ts). */
  asksForMore?: boolean;
  /** Nobody can connect it yet (composioApi.ts, needsOwnApp). */
  notReady?: boolean;
};

export function connectorCard(
  app: Doc<"composioToolkits"> | ComposioToolkit,
): ConnectorCard {
  return {
    slug: app.slug,
    name: app.name,
    description: app.description,
    logoUrl: app.logoUrl ?? null,
    categories: app.categories,
    signIn: app.signIn,
    notReady: app.needsOwnApp === true,
  };
}

async function requireSignIn(ctx: QueryCtx) {
  if (!(await ctx.auth.getUserIdentity())) throw new ConvexError("Sign in to browse connectors.");
}

/** Every app, or one category's, most used first. */
export const page = query({
  args: {
    category: v.optional(v.union(...CATALOG_CATEGORIES.map((category) => v.literal(category)))),
    paginationOpts: paginationOptsValidator,
  },
  handler: async (ctx, { category, paginationOpts }) => {
    await requireSignIn(ctx);
    const found = await ctx.db
      .query("composioShelves")
      .withIndex("by_shelf_and_rank", (q) => q.eq("shelf", category ?? ALL_APPS))
      .paginate({ ...paginationOpts, numItems: Math.min(paginationOpts.numItems, MAX_PAGE) });
    const apps = await Promise.all(
      found.page.map(({ slug }) =>
        ctx.db
          .query("composioToolkits")
          .withIndex("by_slug", (q) => q.eq("slug", slug))
          .unique(),
      ),
    );
    return { ...found, page: apps.filter((app) => app !== null).map(connectorCard) };
  },
});

/** How well a name answers what somebody typed: 0 is best. */
function nameMatch(name: string, typed: string): number {
  const lower = name.toLowerCase();
  if (lower === typed) return 0;
  if (lower.startsWith(typed)) return 1;
  return lower.includes(typed) ? 2 : 3;
}

/** The apps that match what somebody typed: names first, then what the app is
 *  for, and the most used first within each. */
async function searchApps(ctx: QueryCtx, typed: string): Promise<ConnectorCard[]> {
  const text = typed.trim().toLowerCase().slice(0, 80);
  if (!text) return [];
  const [byName, byDescription] = await Promise.all([
    ctx.db
      .query("composioToolkits")
      .withSearchIndex("search_name", (q) => q.search("name", text).eq("offered", true))
      .take(MAX_MATCHES),
    ctx.db
      .query("composioToolkits")
      .withSearchIndex("search_description", (q) => q.search("description", text).eq("offered", true))
      .take(MAX_FOUND),
  ]);
  const named = new Set(byName.map(({ _id }) => _id));
  const apps = [...byName, ...byDescription.filter(({ _id }) => !named.has(_id))];
  const ranked = await Promise.all(
    apps.map(async (app) => {
      const place = await ctx.db
        .query("composioShelves")
        .withIndex("by_slug", (q) => q.eq("slug", app.slug))
        .first();
      return {
        app,
        match: named.has(app._id) ? nameMatch(app.name, text) : 4,
        rank: place?.rank ?? Number.MAX_SAFE_INTEGER,
      };
    }),
  );
  return ranked
    .sort((a, b) => a.match - b.match || a.rank - b.rank)
    .slice(0, MAX_FOUND)
    .map(({ app }) => connectorCard(app));
}

export const search = query({
  args: { search: v.string() },
  handler: async (ctx, args): Promise<ConnectorCard[]> => {
    await requireSignIn(ctx);
    return searchApps(ctx, args.search);
  },
});

/** What overview.searchCatalog answers with once the catalog is saved: the most
 *  used apps when nothing is typed. Null before the first save. */
export const saved = internalQuery({
  args: { search: v.string(), limit: v.number() },
  handler: async (ctx, { search, limit }): Promise<ConnectorCard[] | null> => {
    const top = await ctx.db
      .query("composioShelves")
      .withIndex("by_shelf_and_rank", (q) => q.eq("shelf", ALL_APPS))
      .take(limit);
    if (top.length === 0) return null;
    if (search.trim()) return (await searchApps(ctx, search)).slice(0, limit);
    const apps = await Promise.all(
      top.map(({ slug }) =>
        ctx.db
          .query("composioToolkits")
          .withIndex("by_slug", (q) => q.eq("slug", slug))
          .unique(),
      ),
    );
    return apps.filter((app) => app !== null).map(connectorCard);
  },
});
