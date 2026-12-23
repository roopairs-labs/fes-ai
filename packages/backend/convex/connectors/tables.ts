import { defineTable } from "convex/server";

import { composioToolkitFields } from "./validators";

export const connectorTables = {
  // Cached Composio catalog metadata (name, logo, categories) for the
  // curated Connectors list. Filled by connectors/sync.ts on a cron and on
  // demand; Settings falls back to the names in connectors/catalog.ts.
  composioToolkits: defineTable(composioToolkitFields).index("by_slug", [
    "slug",
  ]),
};
