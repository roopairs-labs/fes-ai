"use client";

import {
  IconAlertTriangle,
  IconAlertTriangleFilled,
  IconCheck,
  IconDots,
  IconPlug,
  IconPlugConnected,
  IconPlugConnectedX,
  IconShieldX,
} from "@tabler/icons-react";
import { AnimatePresence, motion } from "motion/react";

import { IntegrationLogo } from "@/components/integration-logo";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { Connection, ConnectorCard } from "@/lib/connectors-data";
import type { RowStatus } from "../integrations/installed-row";

/* One connector in Settings > Connectors: logo, name, a status line, and
   the one action that fits its state (Connect, Reconnect, or a menu with
   Disconnect). Shared by the curated list and the "More" search. */

function rowStatus(card: ConnectorCard, connection?: Connection): RowStatus {
  switch (connection?.status) {
    case "connected":
      return {
        icon: IconCheck,
        text: "Connected",
        className: "text-emerald-600 dark:text-emerald-400",
      };
    case "needs_reconnect":
      return {
        icon: IconAlertTriangleFilled,
        text: "Needs reconnect",
        className: "text-destructive",
      };
    case "error":
      return {
        icon: IconAlertTriangle,
        text: connection.error ? `Error: ${connection.error}` : "Error",
        className: "text-destructive",
      };
    case "pending":
      return {
        icon: IconAlertTriangle,
        text: "Sign-in not finished",
        className: "text-amber-600 dark:text-amber-400",
      };
    default:
      return {
        icon: IconPlug,
        text: card.categories[0] ?? "Not connected",
        className: "text-muted-foreground",
      };
  }
}

export function ConnectorRow({
  card,
  connection,
  busy,
  onConnect,
  onReconnect,
  onDisconnect,
}: {
  card: ConnectorCard;
  connection?: Connection;
  busy: boolean;
  onConnect: () => void;
  onReconnect: () => void;
  onDisconnect: (revoke: boolean) => void;
}) {
  const status = rowStatus(card, connection);
  const live = connection?.status === "connected";
  const owed =
    connection !== undefined && connection.status !== "connected";

  return (
    <li className="group/row flex items-center gap-3 px-4 py-3.5">
      <IntegrationLogo name={card.name} logoUrl={card.logoUrl} size={40} />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-[13.5px] font-medium">{card.name}</span>
        <AnimatePresence mode="wait" initial={false}>
          <motion.span
            key={status.text}
            initial={{ opacity: 0, y: 2 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -2 }}
            transition={{ duration: 0.13, ease: [0.22, 0.61, 0.36, 1] }}
            className={`flex items-center gap-1 text-[11.5px] ${status.className}`}
          >
            <status.icon size={12} stroke={2} className="shrink-0" />
            <span className="truncate">{status.text}</span>
          </motion.span>
        </AnimatePresence>
      </div>

      <div className="flex shrink-0 items-center gap-1">
        {!connection && (
          <Button
            variant="secondary"
            size="sm"
            disabled={busy}
            onClick={onConnect}
          >
            <IconPlug size={13} stroke={2} />
            Connect
          </Button>
        )}
        {owed && (
          <Button size="sm" disabled={busy} onClick={onReconnect}>
            <IconPlugConnected size={13} stroke={2} />
            {connection.status === "pending" ? "Finish" : "Reconnect"}
          </Button>
        )}
        {connection && (
          <DropdownMenu>
            <DropdownMenuTrigger
              aria-label={`Actions for ${card.name}`}
              className="flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <IconDots size={16} />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" sideOffset={4} className="w-56 p-1">
              <DropdownMenuItem
                variant="destructive"
                onClick={() => onDisconnect(false)}
              >
                <IconPlugConnectedX size={15} />
                Disconnect
              </DropdownMenuItem>
              {live && (
                <DropdownMenuItem
                  variant="destructive"
                  onClick={() => onDisconnect(true)}
                >
                  <IconShieldX size={15} />
                  Disconnect and revoke access
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
    </li>
  );
}
