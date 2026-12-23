import { defineTable } from "convex/server";
import { v } from "convex/values";

import { composioToolkitFields } from "./validators";

export const connectorTables = {
  // Cached Composio catalog metadata (name, logo, categories) for the
  // curated Connectors list. Filled by connectors/sync.ts on a cron and on
  // demand; Settings falls back to the names in connectors/catalog.ts.
  composioToolkits: defineTable(composioToolkitFields).index("by_slug", [
    "slug",
  ]),
  // Webhook ids already applied, so a redelivery is acknowledged and
  // ignored. Swept after a day by connectors/webhooks.ts; signatures older
  // than five minutes are rejected anyway.
  composioWebhookEvents: defineTable({
    webhookId: v.string(),
    receivedAt: v.number(),
  })
    .index("by_webhookId", ["webhookId"])
    .index("by_receivedAt", ["receivedAt"]),
};
