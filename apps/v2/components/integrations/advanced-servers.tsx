"use client";

import { useState } from "react";

import { ServersCard } from "@/components/settings/integrations/servers-card";
import { Disclosure } from "@/components/ui/disclosure";
import type { McpServer } from "@/lib/mcp-servers";

/** A person's own MCP servers, folded under Advanced. The "Connected" view
 *  lists them outright, when there are any. A server that has a card above
 *  isn't repeated here. */
export function AdvancedServers({
  own,
  filter,
}: {
  own: readonly McpServer[];
  filter: "all" | "connected";
}) {
  const [open, setOpen] = useState(false);
  const [wasBroken, setWasBroken] = useState(false);

  const shown = new Set(own.map((server) => server.id));
  const hide = (server: McpServer) => !shown.has(server.id);

  /* Folded away, a server that refuses its sign-in or key would go unnoticed,
     so that opens the section. Fixing it doesn't close it again. */
  const broken = own.some((server) => server.needsReauth);
  if (broken !== wasBroken) {
    setWasBroken(broken);
    if (broken) setOpen(true);
  }

  if (filter === "connected") return own.length > 0 ? <ServersCard hide={hide} /> : null;
  return (
    <Disclosure
      title="Advanced"
      description="Connect your own MCP server."
      open={open}
      onOpenChange={setOpen}
    >
      <div className="p-4">
        <ServersCard hide={hide} />
      </div>
    </Disclosure>
  );
}
