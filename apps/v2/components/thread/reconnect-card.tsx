"use client";

import { useEffect, useRef, useState } from "react";
import { IconCircleCheckFilled, IconKey, IconPlugConnected } from "@tabler/icons-react";
import { motion } from "motion/react";

import { KeyDialog } from "@/components/integrations/key-dialog";
import { useCardActions, type PageDialog } from "@/components/integrations/use-card-actions";
import { IntegrationLogo } from "@/components/integration-logo";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { useConnectedItems } from "@/lib/connected-items";
import type { IntegrationItem } from "@/lib/integration-list";
import { useOAuthResult } from "@/lib/integrations-data";
import type { MessagePhase } from "@/lib/messages";
import { useModelAccess } from "@/lib/model-access";
import { EASE_OUT } from "@/lib/motion";
import { showToast } from "@/lib/toasts";
import { useView } from "@/lib/view";
import { useTurnedOff } from "@/lib/workspace-modules";

/* Under a reply that couldn't use an app because its sign-in had expired: one
   line per app, with the same Reconnect as on the Integrations page. It
   follows the connection, so it says when the app is back. */

/** The servers this reply needs a new sign-in for, each once. */
export function serversToReconnect(phases: readonly MessagePhase[] = []): string[] {
  return [...new Set(phases.flatMap(({ reconnectServerId: id }) => (id ? [id] : [])))];
}

/** Its sign-in works again. */
export const isBack = ({ connection }: IntegrationItem) =>
  connection?.status === "connected" || connection?.status === "paused";

export function ReconnectCards({
  serverIds,
  animate,
  onBack,
  backLine,
}: {
  serverIds: string[];
  animate: boolean;
  /** Every app is back, and at least one of them through these cards. */
  onBack?: () => void;
  /** What a card says once its app is back. */
  backLine?: (name: string) => string;
}) {
  const { openIntegrations, openPricing } = useView();
  const { locks } = useModelAccess();
  const off = useTurnedOff("integrations");
  const connected = useConnectedItems();
  const [dialog, setDialog] = useState<PageDialog | null>(null);
  const { busy, actions } = useCardActions({
    blocked: null,
    openDialog: setDialog,
  });

  /* The sign-in window reports to the whole tab. Only the card that opened it
     answers, and a sign-in that worked shows on the card itself. */
  const opened = useRef(false);
  useOAuthResult(({ ok, error }) => {
    if (!opened.current) return;
    opened.current = false;
    if (!ok) showToast(error ?? "The sign-in didn't finish. Try again.");
  });

  const items = connected.filter(({ connection }) => connection && serverIds.includes(connection.serverId));
  const allBack = items.length > 0 && items.every(isBack);
  const startedHere = useRef(false);
  useEffect(() => {
    if (!allBack || !startedHere.current) return;
    startedHere.current = false;
    onBack?.();
  }, [allBack, onBack]);

  const reconnect = (item: IntegrationItem) => {
    if (item.id.startsWith("server:") ? locks.customServers : locks.connectedApps) {
      openPricing();
      return;
    }
    const signIn = item.connection?.signIn;
    // One of the person's own servers, whose key is edited on that page.
    if (!signIn || (signIn === "keys" && !item.keys)) return openIntegrations();
    opened.current = signIn !== "keys";
    startedHere.current = true;
    actions.reconnect?.(item);
  };

  // Someone else's chat, or an app that has since been disconnected.
  if (off || items.length === 0) return null;

  return (
    <motion.div
      initial={animate ? { opacity: 0, y: 5 } : false}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.22, ease: EASE_OUT }}
      className="mt-2 mb-1 flex w-full max-w-md min-w-0 flex-col gap-2"
    >
      {items.map((item) => (
        <ReconnectCard
          key={item.id}
          item={item}
          busy={busy === item.id}
          onReconnect={() => reconnect(item)}
          backLine={backLine}
        />
      ))}
      <KeyDialog item={dialog?.kind === "keys" ? dialog.item : null} onClose={() => setDialog(null)} />
    </motion.div>
  );
}

export function ReconnectCard({
  item,
  busy,
  onReconnect,
  backLine = (name) => `${name} is connected. Ask again to use it.`,
}: {
  item: IntegrationItem;
  /** Its sign-in is being opened. */
  busy: boolean;
  onReconnect: () => void;
  backLine?: (name: string) => string;
}) {
  const { name, logo, connection } = item;
  const status = connection?.status;
  const back = isBack(item);
  const keys = connection?.signIn === "keys";
  const label = keys ? "Replace keys" : "Reconnect";
  return (
    <div className="flex min-w-0 items-center gap-3 rounded-2xl bg-well px-3.5 py-3 shadow-[inset_0_0_0_1px_var(--well-outline),inset_0_1px_0_0_var(--well-highlight)]">
      <IntegrationLogo name={name} logoUrl={logo.url} iconSvg={logo.svg} tile={logo.tile} size={32} />
      <p role="status" className="min-w-0 flex-1 text-[13px]/[18px] [overflow-wrap:anywhere]">
        {back
          ? backLine(name)
          : status === "finishing"
            ? `Finishing ${name}'s setup…`
            : keys
              ? `${name} no longer accepts your keys.`
              : `${name} needs you to sign in again.`}
      </p>
      {back ? (
        <IconCircleCheckFilled
          size={18}
          aria-hidden
          className="shrink-0 text-emerald-600 dark:text-emerald-400"
        />
      ) : status === "finishing" ? (
        <Spinner />
      ) : (
        <Button size="sm" disabled={busy} aria-label={`${label}: ${name}`} onClick={onReconnect}>
          {keys ? <IconKey size={13} stroke={2} /> : <IconPlugConnected size={13} stroke={2} />}
          {label}
        </Button>
      )}
    </div>
  );
}
