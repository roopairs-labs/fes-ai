"use client";

import { useState } from "react";

import { ServersCard } from "@/components/settings/integrations/servers-card";
import { Disclosure } from "@/components/ui/disclosure";
import { isConnected, ownServerItem } from "@/lib/integration-list";
import { useMcpServers, type McpServer } from "@/lib/mcp-servers";

/** The "Connected" view of a person's own servers. It leaves out the ones that
 *  nobody had signed in to when it opened. One that's added or disconnected
 *  here keeps its row, so it can be connected without looking for it. */
function ConnectedServers({ hide }: { hide: (server: McpServer) => boolean }) {
  const { servers } = useMcpServers();
  const [unfinished, setUnfinished] = useState<ReadonlySet<McpServer["id"]> | null>(null);
  if (servers && !unfinished) {
    const waiting = servers.filter((server) => !isConnected(ownServerItem(server)));
    setUnfinished(new Set(waiting.map((server) => server.id)));
  }
  return (
    <ServersCard
      hide={(server) =>
        hide(server) || (!isConnected(ownServerItem(server)) && unfinished?.has(server.id) !== false)
      }
      hideWhenEmpty
    />
  );
}

/** A person's own MCP servers, folded under Advanced. The "Connected" view
 *  lists the connected ones outright, when there are any. A server that has a
 *  card above isn't repeated here. */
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

  if (filter === "connected") return <ConnectedServers hide={hide} />;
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
