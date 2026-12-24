"use client";

import {
  IconAlertTriangle,
  IconAlertTriangleFilled,
  IconCheck,
  IconDots,
  IconPlug,
  IconPlugConnected,
  IconLoader2,
  IconPlugConnectedX,
  IconShieldCheck,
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
import type { Connection, ConnectorCard, Revocation } from "@/lib/connectors-data";
import {
  connectorStatusLine,
  isWideStatus,
  offersRevoke,
  reminderDismissable,
  reminderLine,
  reminderWhen,
  type ConnectorStatusKind,
} from "@/lib/connector-status";
import type { RowStatus } from "../integrations/installed-row";

/* One connector in Settings > Connectors: logo, name, a status line, and
   the one action that fits its state (Connect, Reconnect, or a menu with
   Disconnect). Under it, one line per revoke still being followed, each
   dismissed on its own and never hidden by the connection or a newer
   revoke. Shared by the curated list and the "More" search. */

const STATUS_LOOK: Record<
  ConnectorStatusKind,
  { icon: RowStatus["icon"]; className: string; spin?: boolean }
> = {
  connected: { icon: IconCheck, className: "text-emerald-600 dark:text-emerald-400" },
  finishing: { icon: IconLoader2, className: "text-muted-foreground", spin: true },
  needs_reconnect: { icon: IconAlertTriangleFilled, className: "text-destructive" },
  error: { icon: IconAlertTriangle, className: "text-destructive" },
  pending: { icon: IconAlertTriangle, className: "text-amber-600 dark:text-amber-400" },
  removing: { icon: IconLoader2, className: "text-muted-foreground", spin: true },
  removed: { icon: IconShieldCheck, className: "text-emerald-600 dark:text-emerald-400" },
  revoke_partial: { icon: IconAlertTriangle, className: "text-amber-600 dark:text-amber-400" },
  revoke_failed: { icon: IconAlertTriangle, className: "text-amber-600 dark:text-amber-400" },
  idle: { icon: IconPlug, className: "text-muted-foreground" },
};

export function ConnectorRow({
  card,
  connection,
  reminders,
  busy,
  onConnect,
  onReconnect,
  onDisconnect,
  onDismiss,
}: {
  card: ConnectorCard;
  connection?: Connection;
  /** This app's revoke reminders, newest first. */
  reminders: Revocation[];
  busy: boolean;
  onConnect: () => void;
  onReconnect: () => void;
  onDisconnect: (revoke: boolean) => void;
  onDismiss: (cleanupId: Revocation["cleanupId"]) => void;
}) {
  const line = connectorStatusLine({
    name: card.name,
    fallback: card.categories[0] ?? "Not connected",
    connection,
  });
  const previous = connection !== undefined || reminders.length > 1;
  const look = STATUS_LOOK[line.kind];
  const status = { ...look, text: line.text };
  const revocable = offersRevoke(connection);
  // "Finishing setup" needs no action from the user; it settles on its own.
  const owed =
    connection !== undefined &&
    connection.status !== "connected" &&
    connection.status !== "finishing";
  const wide = isWideStatus(line.kind);

  const statusLine = (
    <div className="flex min-w-0 flex-col gap-0.5">
      <AnimatePresence mode="wait" initial={false}>
        <motion.span
          key={status.text}
          initial={{ opacity: 0, y: 2 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -2 }}
          transition={{ duration: 0.13, ease: [0.22, 0.61, 0.36, 1] }}
          className={`flex min-w-0 items-start gap-1 text-[11.5px] ${status.className}`}
        >
          <status.icon
            size={12}
            stroke={2}
            className={`mt-[2px] shrink-0 ${status.spin ? "animate-spin" : ""}`}
          />
          {/* Wraps instead of truncating: phones have no hover title. */}
          <span className="min-w-0 [overflow-wrap:anywhere]">{status.text}</span>
        </motion.span>
      </AnimatePresence>
    </div>
  );

  return (
    <li className="group/row flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3.5">
      <IntegrationLogo name={card.name} logoUrl={card.logoUrl} size={40} />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-[13.5px] font-medium">{card.name}</span>
        {wide ? (
          <div className="hidden sm:block">{statusLine}</div>
        ) : (
          statusLine
        )}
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
              {revocable && (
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
      {wide && (
        // Phones: the warning gets the row's full width, under the name and
        // buttons, so the actions can't squeeze it.
        <div className="basis-full pl-[52px] sm:hidden">{statusLine}</div>
      )}
      {reminders.length > 0 && (
        // Revoke reminders always get the full width under the row.
        <ul className="flex basis-full flex-col gap-1.5 pl-[52px]">
          {reminders.map((reminder) => {
            const r = reminderLine(
              card.name,
              reminder.state,
              previous,
              reminderWhen(reminder.at),
            );
            const look = STATUS_LOOK[r.kind];
            return (
              <li key={reminder.cleanupId} className="flex min-w-0 flex-col gap-0.5">
                <span className={`flex min-w-0 items-start gap-1 text-[11.5px] ${look.className}`}>
                  <look.icon
                    size={12}
                    stroke={2}
                    className={`mt-[2px] shrink-0 ${look.spin ? "animate-spin" : ""}`}
                  />
                  <span className="min-w-0 [overflow-wrap:anywhere]">{r.text}</span>
                </span>
                {reminderDismissable(reminder.state) && (
                  <button
                    type="button"
                    onClick={() => onDismiss(reminder.cleanupId)}
                    className="w-fit cursor-pointer text-[11.5px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                  >
                    Dismiss
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </li>
  );
}
