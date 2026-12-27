"use client";

import { ConfirmDialog } from "@/components/confirm-dialog";
import { disconnectToast } from "@/lib/connector-status";
import { useConnectorActions } from "@/lib/connectors-data";
import type { IntegrationItem } from "@/lib/integration-list";
import { errorText, type StoreIntegration } from "@/lib/integrations-data";
import { useMcpServers } from "@/lib/mcp-servers";
import { showToast } from "@/lib/toasts";
import { useLatched } from "@/lib/use-latched";
import { useTurnedOff } from "@/lib/workspace-modules";
import { IntegrationInstallModal } from "./install-modal";
import { KeyDialog } from "./key-dialog";
import type { PageDialog } from "./use-card-actions";

/* The Integrations page's dialogs: an approved listing, pasting keys, and
   "are you sure?" before a disconnect. One at a time. */

function disconnectMessage(item: IntegrationItem, revoke: boolean, off: boolean): string {
  const lost =
    item.connection?.signIn === "keys"
      ? "Chats lose access to its tools, and the saved keys are deleted."
      : revoke
        ? `Chats lose access to its tools, and FES AI asks ${item.name} to revoke the sign-in too.`
        : "Chats lose access to its tools.";
  if (off) return `${lost} You can't connect it again while Integrations is off.`;
  return item.connect === null
    ? `${lost} It isn't offered any more, so you can't connect it again.`
    : `${lost} You can connect again any time.`;
}

export function PageDialogs({
  dialog,
  listing,
  onClose,
  onRequireAuth,
}: {
  dialog: PageDialog | null;
  /** The approved listing that is open, read live so its state stays fresh. */
  listing: StoreIntegration | null;
  onClose: () => void;
  onRequireAuth?: () => void;
}) {
  const connectors = useConnectorActions();
  const { removeServer } = useMcpServers();
  const leaving = useLatched(dialog?.kind === "disconnect" ? dialog : null);
  const off = useTurnedOff("integrations");

  const disconnect = async (item: IntegrationItem, revoke: boolean) => {
    if (!item.connection) return;
    const { serverId, signIn } = item.connection;
    try {
      if (signIn === "composio") {
        showToast(disconnectToast(item.name, await connectors.disconnect(serverId, revoke)));
      } else {
        await removeServer({ id: serverId });
        showToast(disconnectToast(item.name, "removed"));
      }
    } catch (error) {
      showToast(errorText(error, "Couldn't disconnect that. Try again."));
    }
  };

  return (
    <>
      <IntegrationInstallModal
        integration={listing}
        onClose={onClose}
        onRequireAuth={onRequireAuth}
      />
      <KeyDialog item={dialog?.kind === "keys" ? dialog.item : null} onClose={onClose} />
      {leaving && (
        <ConfirmDialog
          open={dialog?.kind === "disconnect"}
          onOpenChange={(open) => {
            if (!open) onClose();
          }}
          title={`Disconnect ${leaving.item.name}?`}
          message={disconnectMessage(leaving.item, leaving.revoke, off)}
          confirmLabel="Disconnect"
          destructive
          onConfirm={() => void disconnect(leaving.item, leaving.revoke)}
        />
      )}
    </>
  );
}
