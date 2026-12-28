"use client";

import {
  IconAlertTriangle,
  IconAlertTriangleFilled,
  IconCheck,
  IconDots,
  IconKey,
  IconLoader2,
  IconPlayerPause,
  IconPlayerPlay,
  IconPlug,
  IconPlugConnected,
  IconPlugConnectedX,
  IconShieldCheck,
  IconShieldX,
  type Icon,
} from "@tabler/icons-react";
import { AnimatePresence, motion } from "motion/react";

import { IntegrationLogo } from "@/components/integration-logo";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import type { Revocation } from "@/lib/connectors-data";
import {
  connectorStatusLine,
  isWideStatus,
  offersRevoke,
  reminderDismissable,
  reminderLine,
  reminderWhen,
  type ConnectorStatusKind,
} from "@/lib/connector-status";
import type { IntegrationItem } from "@/lib/integration-list";
import { EASE_OUT } from "@/lib/motion";
import { VerifiedBadge } from "./verified-badge";

/* The one card on the Integrations page, whatever the app connects through:
   what it does, or how its connection is doing, with one button. Everything
   else about a connection sits in its menu. Under it, one line per disconnect
   FES AI is still following up at the app. */

const STATUS_LOOK: Record<
  Exclude<ConnectorStatusKind, "idle">,
  { icon: Icon; className: string; spin?: boolean }
> = {
  connected: { icon: IconCheck, className: "text-emerald-700 dark:text-emerald-400" },
  last_failed: { icon: IconAlertTriangle, className: "text-amber-700 dark:text-amber-400" },
  unchecked: { icon: IconKey, className: "text-muted-foreground" },
  paused: { icon: IconPlayerPause, className: "text-muted-foreground" },
  finishing: { icon: IconLoader2, className: "text-muted-foreground", spin: true },
  needs_reconnect: { icon: IconAlertTriangleFilled, className: "text-destructive" },
  error: { icon: IconAlertTriangle, className: "text-destructive" },
  pending: { icon: IconAlertTriangle, className: "text-amber-700 dark:text-amber-400" },
  removing: { icon: IconLoader2, className: "text-muted-foreground", spin: true },
  removed: { icon: IconShieldCheck, className: "text-emerald-700 dark:text-emerald-400" },
  revoke_partial: { icon: IconAlertTriangle, className: "text-amber-700 dark:text-amber-400" },
  revoke_failed: { icon: IconAlertTriangle, className: "text-amber-700 dark:text-amber-400" },
};

function StatusText({ kind, text }: { kind: ConnectorStatusKind; text: string }) {
  if (kind === "idle") return null;
  const look = STATUS_LOOK[kind];
  return (
    <span className={`flex min-w-0 items-start gap-1 text-[12px]/4 ${look.className}`}>
      <look.icon
        size={12}
        stroke={2}
        className={`mt-[2px] shrink-0 ${look.spin ? "animate-spin" : ""}`}
      />
      {/* Wraps instead of truncating: phones have no hover title. */}
      <span className="min-w-0 [overflow-wrap:anywhere]">{text}</span>
    </span>
  );
}

/** The button on a card that needs the person: its words, and how its name
 *  starts for a screen reader. The app's name goes last, since a page can have
 *  several of these. */
function fixButton(keys: boolean, pending: boolean): { text: string; spoken: string } {
  if (keys) {
    return pending
      ? { text: "Add keys", spoken: "Add keys for" }
      : { text: "Replace keys", spoken: "Replace keys for" };
  }
  return pending
    ? { text: "Finish", spoken: "Finish connecting" }
    : { text: "Reconnect", spoken: "Reconnect" };
}

/** One line of text that fades out and in as it changes, comes or goes. */
function Fade({
  show,
  text,
  className,
  children,
}: {
  show: boolean;
  text: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <AnimatePresence mode="wait" initial={false}>
      {show && (
        <motion.div
          key={text}
          initial={{ opacity: 0, y: 2 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -2 }}
          transition={{ duration: 0.13, ease: EASE_OUT }}
          className={className}
        >
          {children}
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/** A card has no button for an action that's left out. While Integrations is
 *  off for someone, disconnecting is all they can do. */
export type CardActions = {
  connect?: (item: IntegrationItem) => void;
  /** Sign in again, finish a sign-in, or replace keys. */
  reconnect?: (item: IntegrationItem) => void;
  setEnabled?: (item: IntegrationItem, enabled: boolean) => void;
  disconnect: (item: IntegrationItem, revoke: boolean) => void;
  dismiss: (reminder: Revocation) => void;
};

export function IntegrationCard({
  item,
  busy,
  actions,
}: {
  item: IntegrationItem;
  /** This app's sign-in is being opened. */
  busy: boolean;
  actions: CardActions;
}) {
  const { connection, logo, reminders, name } = item;
  const { connect, reconnect } = actions;
  const account = connection?.account ?? "";
  const line = connectorStatusLine({
    name,
    fallback: item.description,
    connection: connection ?? undefined,
  });
  // A status that needs the person to do something brings its own button.
  const owed =
    line.kind === "pending" || line.kind === "needs_reconnect" || line.kind === "error";
  const idle = line.kind === "idle";
  const wide = isWideStatus(line.kind);
  const fix = fixButton(connection?.signIn === "keys", line.kind === "pending");

  return (
    <article className="flex h-full flex-wrap content-start items-start gap-x-3 gap-y-2.5 rounded-xl border border-border bg-surface p-3.5">
      <IntegrationLogo name={name} logoUrl={logo.url} iconSvg={logo.svg} tile={logo.tile} size={40} />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5 self-center">
        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
          <h3 className="flex min-w-0 items-center gap-1.5">
            <span className="min-w-0 text-[13.5px]/5 font-medium [overflow-wrap:anywhere]">{name}</span>
            {item.verified && <VerifiedBadge size={13} />}
          </h3>
          {item.signIn && (
            <span className="rounded-full bg-muted px-1.5 py-px text-[11px]/4 font-medium text-muted-foreground">
              {item.signIn}
            </span>
          )}
        </div>
        <Fade show={!idle} text={line.text} className={wide ? "hidden sm:block" : undefined}>
          <StatusText {...line} />
        </Fade>
        <Fade show={account !== ""} text={account}>
          <p className="text-[12px]/4 text-muted-foreground [overflow-wrap:anywhere]">{account}</p>
        </Fade>
      </div>

      <div className="flex shrink-0 items-center gap-1 self-center">
        {connection === undefined && <Skeleton className="h-7 w-[84px] rounded-full" />}
        {connection === null && item.notReady && (
          <span className="text-[12px]/4 text-muted-foreground">Not available yet</span>
        )}
        {connection === null && !item.notReady && connect && (
          <Button
            variant="secondary"
            size="sm"
            disabled={busy}
            aria-label={`Connect ${name}`}
            onClick={() => connect(item)}
          >
            <IconPlug size={13} stroke={2} />
            Connect
          </Button>
        )}
        {connection && owed && connection.signIn && reconnect && (
          <Button
            size="sm"
            disabled={busy}
            aria-label={`${fix.spoken} ${name}`}
            onClick={() => reconnect(item)}
          >
            {connection.signIn === "keys" ? (
              <IconKey size={13} stroke={2} />
            ) : (
              <IconPlugConnected size={13} stroke={2} />
            )}
            {fix.text}
          </Button>
        )}
        {connection && (
          <ConnectionMenu item={item} connection={connection} owed={owed} actions={actions} />
        )}
      </div>

      {/* What the app does gets the card's full width, under the name and the
          button, so neither can squeeze it. So does a warning on a phone. */}
      <Fade
        show={wide || (idle && line.text !== "")}
        text={line.text}
        className={wide ? "basis-full sm:hidden" : "basis-full"}
      >
        {idle ? (
          <p className="text-[12.5px]/[17px] text-muted-foreground">{line.text}</p>
        ) : (
          <StatusText {...line} />
        )}
      </Fade>
      {item.note && (!connection || (owed && item.asksForMore)) && (
        <p className="basis-full text-[12px]/4 text-muted-foreground/80">{item.note}</p>
      )}
      {reminders.length > 0 && (
        <Reminders
          name={name}
          reminders={reminders}
          previous={Boolean(connection) || reminders.length > 1}
          onDismiss={actions.dismiss}
        />
      )}
    </article>
  );
}

function ConnectionMenu({
  item,
  connection,
  owed,
  actions,
}: {
  item: IntegrationItem;
  connection: NonNullable<IntegrationItem["connection"]>;
  owed: boolean;
  actions: CardActions;
}) {
  const { status, signIn } = connection;
  const { disconnect } = actions;
  const setEnabled = status === "connected" || status === "paused" ? actions.setEnabled : undefined;
  const signInAgain = signIn && !owed ? actions.reconnect : undefined;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`Actions for ${item.name}`}
        className="flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground coarse:size-9"
      >
        <IconDots size={16} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" sideOffset={4} className="w-60 p-1">
        {setEnabled && (
          <DropdownMenuItem onClick={() => setEnabled(item, status === "paused")}>
            {status === "paused" ? <IconPlayerPlay size={15} /> : <IconPlayerPause size={15} />}
            {status === "paused" ? "Resume" : "Pause"}
          </DropdownMenuItem>
        )}
        {signInAgain && (
          <DropdownMenuItem onClick={() => signInAgain(item)}>
            {signIn === "keys" ? <IconKey size={15} /> : <IconPlugConnected size={15} />}
            {signIn === "keys" ? "Replace keys" : "Sign in again"}
          </DropdownMenuItem>
        )}
        {(setEnabled || signInAgain) && <DropdownMenuSeparator />}
        <DropdownMenuItem variant="destructive" onClick={() => disconnect(item, false)}>
          <IconPlugConnectedX size={15} />
          Disconnect
        </DropdownMenuItem>
        {offersRevoke(connection) && (
          <DropdownMenuItem variant="destructive" onClick={() => disconnect(item, true)}>
            <IconShieldX size={15} />
            Disconnect and revoke access
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Disconnects still being followed up at the app. Each is dismissed on its
 *  own, and a new connection never hides one. */
function Reminders({
  name,
  reminders,
  previous,
  onDismiss,
}: {
  name: string;
  reminders: Revocation[];
  previous: boolean;
  onDismiss: CardActions["dismiss"];
}) {
  return (
    <ul className="flex basis-full flex-col gap-1.5">
      {reminders.map((reminder) => (
        <li key={reminder.cleanupId} className="flex min-w-0 flex-col items-start gap-0.5">
          <StatusText
            {...reminderLine(name, reminder.state, previous, reminderWhen(reminder.at))}
          />
          {reminderDismissable(reminder.state) && (
            <button
              type="button"
              aria-label={`Dismiss the note about ${name}`}
              onClick={(event) => {
                // It goes away with its note, so the keyboard moves to the
                // card's own button.
                event.currentTarget.closest("article")?.querySelector("button")?.focus();
                onDismiss(reminder);
              }}
              className="cursor-pointer pl-4 text-[12px]/4 text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
            >
              Dismiss
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}
