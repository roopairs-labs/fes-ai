import { v } from "convex/values";

import { internal } from "../_generated/api";
import type { Doc } from "../_generated/dataModel";
import { internalMutation } from "../_generated/server";
import { isLegacyComposio } from "./state";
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
