"use client";

import { useState } from "react";

import type { Id } from "@whirl/backend/convex/_generated/dataModel";
import { useConnectorActions } from "@/lib/connectors-data";
import { firstSignInUrl } from "@/lib/integration-connect";
import type { IntegrationItem } from "@/lib/integration-list";
import { errorText, openAuthPopup } from "@/lib/integrations-data";
import { useMcpServers } from "@/lib/mcp-servers";
import { showToast } from "@/lib/toasts";
import type { CardActions } from "./integration-card";

/** The steps that need more than a button on the card. */
export type PageDialog =
  | { kind: "listing"; id: Id<"integrations"> }
  | { kind: "keys"; item: IntegrationItem }
  | { kind: "disconnect"; item: IntegrationItem; revoke: boolean };

/** What the cards' buttons do. An app connects through Composio, through its
 *  own sign-in or with pasted keys, and nobody has to know which.
 *  `blocked` answers Connect instead, for someone who can't connect yet. */
export function useCardActions({
  blocked,
  openDialog,
}: {
  blocked: (() => void) | null;
  openDialog: (dialog: PageDialog) => void;
}): { busy: string | null; actions: CardActions } {
  const connectors = useConnectorActions();
  const { addServer, removeServer, setServerEnabled, startOAuth } = useMcpServers();
  const [busy, setBusy] = useState<string | null>(null);

  const signIn = async (item: IntegrationItem, start: () => Promise<"popup" | "connected">) => {
    setBusy(item.id);
    try {
      if ((await start()) === "connected") showToast(`${item.name} connected.`);
    } catch (error) {
      showToast(errorText(error, "Couldn't start the sign-in. Try again."));
    } finally {
      setBusy((current) => (current === item.id ? null : current));
    }
  };

  const viaPopup = async (url: () => Promise<string>): Promise<"popup"> => {
    await openAuthPopup(url);
    return "popup";
  };

  const connect = (item: IntegrationItem) => {
    const { connect: how, name } = item;
    // A listing's own dialog handles signing in and plans.
    if (how?.via === "listing") return openDialog({ kind: "listing", id: how.id });
    if (blocked) return blocked();
    if (how?.via === "keys") return openDialog({ kind: "keys", item });
    if (how?.via === "composio") return void signIn(item, () => connectors.connect(how.toolkit));
    if (how?.via === "oauth") {
      const app = { name, url: how.url };
      void signIn(item, () =>
        viaPopup(() => firstSignInUrl(app, { addServer, startOAuth, removeServer })),
      );
    }
  };

  const reconnect = (item: IntegrationItem) => {
    if (!item.connection) return;
    if (blocked) return blocked();
    const { serverId, signIn: how } = item.connection;
    if (how === "keys") return openDialog({ kind: "keys", item });
    if (how === "composio") return void signIn(item, () => connectors.reconnect(serverId));
    if (how === "oauth") {
      void signIn(item, () =>
        viaPopup(async () => (await startOAuth({ id: serverId })).authorizationUrl),
      );
    }
  };

  return {
    busy,
    actions: {
      connect,
      reconnect,
      setEnabled: (item, enabled) => {
        if (!item.connection) return;
        setServerEnabled({ id: item.connection.serverId, enabled }).catch((error: unknown) =>
          showToast(errorText(error, `Couldn't ${enabled ? "resume" : "pause"} that. Try again.`)),
        );
      },
      disconnect: (item, revoke) => openDialog({ kind: "disconnect", item, revoke }),
      dismiss: (reminder) => {
        connectors
          .dismissRevocation(reminder.cleanupId)
          .catch((error: unknown) =>
            showToast(errorText(error, "Couldn't dismiss that. Try again.")),
          );
      },
    },
  };
}
