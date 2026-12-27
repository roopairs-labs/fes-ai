"use client";

import { useState } from "react";

import { useConnectorsOverview } from "@/lib/connectors-data";
import { listIntegrations, ownServerItem, ownServers } from "@/lib/integration-list";
import { useInstalledIntegrations } from "@/lib/integrations-data";
import { useMcpServers } from "@/lib/mcp-servers";
import { CardGroup } from "./card-group";
import { HiddenReminders } from "./hidden-reminders";
import type { CardActions } from "./integration-card";
import { PageDialogs } from "./page-dialogs";
import { useCardActions, type PageDialog } from "./use-card-actions";

/** What's left of the Integrations page for someone who had it turned off:
 *  everything they connected, their own MCP servers too, so they can still
 *  disconnect it. */
export function KeptConnections() {
  const overview = useConnectorsOverview();
  const installed = useInstalledIntegrations();
  const { servers } = useMcpServers();
  const [dialog, setDialog] = useState<PageDialog | null>(null);
  const { disconnect, dismiss } = useCardActions({ blocked: null, openDialog: setDialog }).actions;
  const actions: CardActions = { disconnect, dismiss };

  // The store itself isn't shown. Null would mean it's still loading, and
  // apps from it wait for that.
  const { apps } = listIntegrations({ overview, store: [], installed, servers });
  const all = [...apps, ...ownServers(servers, apps).map(ownServerItem)];
  const connected = all.filter((item) => item.connection);
  const leaving = all.filter((item) => !item.connection && item.reminders.length > 0);

  return (
    // One box, or the page's own gap would add to the space under each group.
    <div>
      {connected.length > 0 && (
        <CardGroup
          title="Still connected"
          description="Chats don't use these while Integrations is off."
          items={connected}
          busy={null}
          actions={actions}
        />
      )}
      {leaving.length > 0 && (
        <CardGroup title="Recently disconnected" items={leaving} busy={null} actions={actions} />
      )}
      {overview && <HiddenReminders hidden={overview.hiddenRevocations} />}
      <PageDialogs dialog={dialog} listing={null} onClose={() => setDialog(null)} />
    </div>
  );
}
