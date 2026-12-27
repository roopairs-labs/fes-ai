import { formatRelative } from "./relative-time";

/* What a card on the Integrations page says: the connection's status line,
   and separately one reminder per revoke still being followed
   (overview.revocations, newest first). Reminders don't depend on the
   connection: a new connection, or a newer account's success, never hides
   an older account's unconfirmed revoke. "Access removed" only once
   Composio confirmed the revoke request itself and reported every grant
   subject revoked; its revoke is best effort per provider, so a partial
   answer asks the user to check the app (backend state.isFullRevoke). */

export type ConnectorStatusKind =
  | "connected"
  | "needs_permission"
  | "last_failed"
  | "unchecked"
  | "paused"
  | "finishing"
  | "needs_reconnect"
  | "error"
  | "pending"
  | "removing"
  | "removed"
  | "revoke_partial"
  | "revoke_failed"
  | "idle";

export type StatusLineInput = {
  name: string;
  fallback: string;
  connection?: {
    status: string;
    error: string | null;
    connectedAt?: number | null;
    needsPermission?: boolean;
    /** "keys" when the person pasted keys instead of signing in. */
    signIn?: string | null;
  };
};

export type ReminderState = "removing" | "removed" | "partial" | "failed";

export function connectorStatusLine({
  fallback,
  connection,
}: StatusLineInput): { kind: ConnectorStatusKind; text: string } {
  const keys = connection?.signIn === "keys";
  switch (connection?.status) {
    case "connected": {
      if (connection.needsPermission) {
        return {
          kind: "needs_permission",
          text: "Connected, but one tool needs another permission",
        };
      }
      // Saved keys prove nothing until the app has accepted them once.
      const unproven = keys && !connection.connectedAt;
      // The sign-in is fine, so there is nothing to fix: the next chat may work.
      if (connection.error) {
        return {
          kind: "last_failed",
          text: unproven
            ? "Keys saved, but the last chat couldn't use them"
            : "Connected, but the last chat couldn't use it",
        };
      }
      if (unproven) return { kind: "unchecked", text: "Keys saved, not checked yet" };
      return {
        kind: "connected",
        text: connection.connectedAt
          ? `Connected ${formatRelative(connection.connectedAt)}`
          : "Connected",
      };
    }
    case "paused":
      return { kind: "paused", text: "Paused" };
    case "finishing":
      return { kind: "finishing", text: "Finishing setup…" };
    case "needs_reconnect":
      return {
        kind: "needs_reconnect",
        text: keys
          ? "Its keys stopped working"
          : connection.needsPermission
            ? "Needs another permission"
            : "Sign-in expired",
      };
    case "error":
      return { kind: "error", text: connection.error ?? "Couldn't connect" };
    case "pending":
      return { kind: "pending", text: keys ? "Keys missing" : "Sign-in not finished" };
  }
  return { kind: "idle", text: fallback };
}

/**
 * One revoke reminder. `previous` (the app is connected again, or more than
 * one reminder shows) names it as an earlier account's, with when it was
 * disconnected (`when`, already formatted), so it can't be read as the
 * current connection's and reminders can be told apart.
 */
export function reminderLine(
  name: string,
  state: ReminderState,
  previous: boolean,
  when = "",
): { kind: ConnectorStatusKind; text: string } {
  const lead = previous
    ? `Previous ${name} account${when ? ` (disconnected ${when})` : ""}: `
    : "";
  switch (state) {
    case "removing":
      return {
        kind: "removing",
        text: previous
          ? `${lead}we're still removing access at ${name}.`
          : `Disconnected from FES AI. We're still removing access at ${name}.`,
      };
    case "removed":
      return { kind: "removed", text: previous ? `${lead}access removed.` : "Access removed" };
    case "partial":
      return {
        kind: "revoke_partial",
        text: `${lead}${previous ? "we" : "We"} asked ${name} to revoke access. Check ${name}'s settings to be sure.`,
      };
    case "failed":
      return {
        kind: "revoke_failed",
        text: `${lead}${previous ? "we" : "We"} couldn't confirm access was removed. Revoke it in ${name}'s settings.`,
      };
  }
}

/** "Dec 24, 3:05 PM" in the viewer's locale and time zone. */
export function reminderWhen(at: number, locale?: string, timeZone?: string): string {
  return new Intl.DateTimeFormat(locale, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    ...(timeZone ? { timeZone } : {}),
  }).format(at);
}

export type HiddenRevocations = {
  hiddenPending: number;
  hiddenPendingCapped: boolean;
  hiddenSettled: number;
  hiddenSettledCapped: boolean;
};

/** The "+N more" lines when the page holds back unresolved reminders past
 *  its per-state limit. Pending ones can't be dismissed, so they only say
 *  they're still being removed; settled ones point at dismissing. */
export function hiddenRemindersText(hidden: HiddenRevocations): string[] {
  const count = (n: number, capped: boolean) => (capped ? `+${n} or more` : `+${n} more`);
  const lines: string[] = [];
  if (hidden.hiddenPending > 0) {
    lines.push(`${count(hidden.hiddenPending, hidden.hiddenPendingCapped)} still being removed.`);
  }
  if (hidden.hiddenSettled > 0) {
    const noun = hidden.hiddenSettled === 1 && !hidden.hiddenSettledCapped ? "reminder" : "reminders";
    lines.push(
      `${count(hidden.hiddenSettled, hidden.hiddenSettledCapped)} ${noun} not shown. Dismiss older ones to see them.`,
    );
  }
  return lines;
}

/** A reminder can be dismissed once settled; a pending one can't. */
export function reminderDismissable(state: ReminderState): boolean {
  return state !== "removing";
}

/** Status lines long enough to need their own full-width row on phones
 *  (under the name and buttons) instead of the narrow text column. */
export function isWideStatus(kind: ConnectorStatusKind): boolean {
  return (
    kind === "removing" ||
    kind === "removed" ||
    kind === "revoke_partial" ||
    kind === "revoke_failed" ||
    kind === "needs_permission" ||
    kind === "last_failed" ||
    kind === "error"
  );
}

/** Whether the row offers "Disconnect and revoke access": any connection
 *  with a committed account at Composio, live or not. A plain disconnect
 *  deletes the account without revoking the grant upstream, so a row stuck
 *  in "Needs reconnect" or "Finishing setup" must still be revocable. */
export function offersRevoke(connection?: { canRevoke: boolean }): boolean {
  return connection?.canRevoke === true;
}

/** The toast after a disconnect: a revoke is never announced as done. */
export function disconnectToast(name: string, result: "removed" | "revoking"): string {
  return result === "revoking"
    ? `Disconnected from FES AI. We're still removing access at ${name}.`
    : `${name} disconnected.`;
}
