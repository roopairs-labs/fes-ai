"use client";

import { useState } from "react";

import { ConfirmDialog } from "@/components/confirm-dialog";
import {
  useConnectorActions,
  type Connection,
  type ConnectorCard,
  type Revocation,
} from "@/lib/connectors-data";
import { disconnectToast } from "@/lib/connector-status";
import { errorText } from "@/lib/integrations-data";
import { showToast } from "@/lib/toasts";
import { ConnectorRow } from "./connector-row";

/* A list of connector rows plus the plumbing they share: connect via the
   sign-in popup, reconnect, and a confirm step before disconnecting. Used
   for the curated list, the user's other connectors, and search results. */

type PendingDisconnect = { connection: Connection; revoke: boolean };

export function ConnectorList({
  cards,
  connections,
  revocations = [],
}: {
  cards: ConnectorCard[];
  connections: Connection[];
  revocations?: Revocation[];
}) {
  const actions = useConnectorActions();
  const [busy, setBusy] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<PendingDisconnect | null>(
    null,
  );

  const bySlug = new Map(connections.map((c) => [c.toolkit, c]));
  // Newest first, as overview returns them.
  const remindersBySlug = new Map<string, Revocation[]>();
  for (const r of revocations) {
    remindersBySlug.set(r.toolkit, [...(remindersBySlug.get(r.toolkit) ?? []), r]);
  }

  const run = async (key: string, start: () => Promise<"popup" | "connected">) => {
    setBusy(key);
    try {
      if ((await start()) === "connected") showToast("Connected.");
    } catch (error) {
      showToast(errorText(error, "Couldn't start the sign-in. Try again."));
    } finally {
      setBusy(null);
    }
  };

  const disconnect = ({ connection, revoke }: PendingDisconnect) => {
    actions
      .disconnect(connection.serverId, revoke)
      .then((result) => showToast(disconnectToast(connection.name, result)))
      .catch((error: unknown) =>
        showToast(errorText(error, "Couldn't disconnect that. Try again.")),
      );
  };

  return (
    <>
      <ul className="flex flex-col divide-y divide-border">
        {cards.map((card) => {
          const connection = bySlug.get(card.slug);
          const reminders = remindersBySlug.get(card.slug) ?? [];
          return (
            <ConnectorRow
              key={card.slug}
              card={card}
              connection={connection}
              reminders={reminders}
              busy={busy === card.slug}
              onConnect={() =>
                run(card.slug, () => actions.connect(card.slug))
              }
              onReconnect={() =>
                connection &&
                run(card.slug, () => actions.reconnect(connection.serverId))
              }
              onDisconnect={(revoke) =>
                connection && setConfirming({ connection, revoke })
              }
              onDismiss={(cleanupId) => void actions.dismissRevocation(cleanupId)}
            />
          );
        })}
      </ul>

      <ConfirmDialog
        open={confirming !== null}
        onOpenChange={(open) => {
          if (!open) setConfirming(null);
        }}
        title={`Disconnect ${confirming?.connection.name ?? "this connector"}?`}
        message={
          confirming?.revoke
            ? "Chats lose access, and FES AI asks the provider to revoke the sign-in too. You can connect again any time."
            : "Chats lose access to its tools. You can connect again any time."
        }
        confirmLabel="Disconnect"
        destructive
        onConfirm={() => {
          if (confirming) disconnect(confirming);
          setConfirming(null);
        }}
      />
    </>
  );
}
