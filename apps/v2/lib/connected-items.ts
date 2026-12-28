"use client";

import { useMemo } from "react";

import { useConnectorsOverview } from "./connectors-data";
import { listIntegrations, ownServerItem, ownServers, type IntegrationItem } from "./integration-list";
import { useInstalledIntegrations } from "./integrations-data";
import { useMcpServers } from "./mcp-servers";

/** Everything the person connected, or disconnected and FES AI is still
 *  following up, with their own MCP servers. Without the rest of the store. */
export function useConnectedItems(): IntegrationItem[] {
  const overview = useConnectorsOverview();
  const installed = useInstalledIntegrations();
  const { servers } = useMcpServers();
  return useMemo(() => {
    // The store itself isn't shown. Null would mean it's still loading, and
    // apps from it wait for that.
    const { apps } = listIntegrations({ overview, store: [], installed, servers });
    return [...apps, ...ownServers(servers, apps).map(ownServerItem)];
  }, [overview, installed, servers]);
}
