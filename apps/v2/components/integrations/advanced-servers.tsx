"use client";

import { useState } from "react";

import { ServersCard } from "@/components/settings/integrations/servers-card";
import { Disclosure } from "@/components/ui/disclosure";
import type { IntegrationItem } from "@/lib/integration-list";
import { useMcpServers, type McpServer } from "@/lib/mcp-servers";

/** A person's own MCP servers, folded under Advanced. The "Connected" view
 *  lists them outright, when there are any. A server that has a card above
 *  isn't repeated here. */
export function AdvancedServers({
  apps,
  filter,
}: {
  apps: readonly IntegrationItem[];
  filter: "all" | "connected";
}) {
  const { servers } = useMcpServers();
  const [toggled, setToggled] = useState<boolean | null>(null);

  const onCards = new Set(apps.map((app) => app.connection?.serverId));
  const hide = (server: McpServer) => onCards.has(server.id);
  const own = (servers ?? []).filter((server) => !server.fromStore && !hide(server));

  if (filter === "connected") return own.length > 0 ? <ServersCard hide={hide} /> : null;

  // Folded away, a server that stopped working would go unnoticed.
  const broken = own.some((server) => server.needsReauth || server.lastError !== undefined);
  return (
    <Disclosure
      title="Advanced"
      description="Connect your own MCP server."
      open={toggled ?? broken}
      onOpenChange={setToggled}
    >
      <ServersCard hide={hide} />
    </Disclosure>
  );
}
