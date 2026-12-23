import { ConvexError, v } from "convex/values";

import type { Doc } from "../_generated/dataModel";
import { action, query } from "../_generated/server";
import { CURATED_TOOLKITS } from "./catalog";
import {
  ComposioApiError,
  composioApiKey,
  createComposioClient,
} from "./composioApi";
import { currentInstall } from "./rows";
import type { ConnectorStatus } from "./validators";

// What Settings > Connectors reads: the curated list with cached branding,
// the user's own connections, and whether this server has Composio at all.

const SEARCH_LIMIT = 30;

export type ConnectorCard = {
  slug: string;
  name: string;
  description: string;
  logoUrl: string | null;
  categories: string[];
};

export type ConnectionView = {
  serverId: Doc<"mcpServers">["_id"];
  toolkit: string;
  name: string;
  status: ConnectorStatus;
  error: string | null;
  connectedAt: number | null;
};

/** The status Settings shows: a credential the gateway saw rejected (401)
 * reads as "Needs reconnect" even before Composio's webhook arrives. */
function displayStatus(row: Doc<"mcpServers">): ConnectorStatus {
  const install = currentInstall(row);
  if (!install) return "needs_reconnect";
  if (install.status === "connected" && row.authExpiredAt !== undefined) {
    return "needs_reconnect";
  }
  return install.status;
}

export const overview = query({
  args: {},
  handler: async (ctx) => {
    const configured = composioApiKey() !== null;
    const curated: ConnectorCard[] = await Promise.all(
      CURATED_TOOLKITS.map(async ({ slug, name }) => {
        const cached = await ctx.db
          .query("composioToolkits")
          .withIndex("by_slug", (q) => q.eq("slug", slug))
          .unique();
        return {
          slug,
          name: cached?.name ?? name,
          description: cached?.description ?? "",
          logoUrl: cached?.logoUrl ?? null,
          categories: cached?.categories ?? [],
        };
      }),
    );

    const identity = await ctx.auth.getUserIdentity();
    const rows = identity
      ? await ctx.db
          .query("mcpServers")
          .withIndex("by_user", (q) => q.eq("userId", identity.subject))
          .collect()
      : [];
    const connections: ConnectionView[] = [];
    for (const row of rows) {
      const install = currentInstall(row);
      if (!install || row.integrationId) continue;
      connections.push({
        serverId: row._id,
        toolkit: install.toolkit,
        name: row.name,
        status: displayStatus(row),
        error: install.error ?? row.lastError ?? null,
        connectedAt: row.lastConnectedAt ?? null,
      });
    }
    return { configured, signedIn: identity !== null, curated, connections };
  },
});

/** The "More" view: search Composio's full catalog. */
export const searchCatalog = action({
  args: { search: v.string() },
  handler: async (ctx, args): Promise<ConnectorCard[]> => {
    if (!(await ctx.auth.getUserIdentity())) {
      throw new ConvexError("Sign in to browse connectors.");
    }
    const key = composioApiKey();
    if (!key) throw new ConvexError("Connectors are not set up on this server.");
    const search = args.search.trim().slice(0, 80);
    try {
      const toolkits = await createComposioClient(key).listToolkits({
        search: search || undefined,
        limit: SEARCH_LIMIT,
      });
      return toolkits.map((t) => ({
        slug: t.slug,
        name: t.name,
        description: t.description,
        logoUrl: t.logoUrl ?? null,
        categories: t.categories,
      }));
    } catch (error) {
      if (error instanceof ComposioApiError) {
        throw new ConvexError(error.message);
      }
      throw new ConvexError("Couldn't reach Composio. Try again in a moment.");
    }
  },
});
