"use client";

import { useState } from "react";
import { IconAlertTriangleFilled, IconLoader2 } from "@tabler/icons-react";

import { Button } from "@/components/ui/button";
import { ROLE_LABELS, type TeamRole } from "@/lib/team-access";
import type { InviteRow } from "@/lib/team-api";
import { inviteActions, inviteLine, type InviteLine, type InviteRole } from "@/lib/team-list";
import { cn } from "@/lib/utils";
import { CopyInviteLink } from "./copy-invite-link";
import { InviteLinkResult } from "./invite-form";
import { PersonRow, RowNote } from "./person-row";
import { RolePicker } from "./role-picker";

type Context<Row extends InviteRow> = {
  /** The viewer's own role. */
  role: TeamRole;
  /** Whether invites can be emailed here at all. */
  emailOn: boolean;
  /** What to call someone, and what to say under it. Just their address if left out. */
  about?: (invite: Row) => { name: string; lines: string[] };
  /** Each rejects when the server refused, after the caller showed why. Without
   *  onSetRole the role is only shown. */
  onSetRole?: (invite: Row, role: InviteRole) => Promise<unknown>;
  onResend: (invite: Row) => Promise<unknown>;
  onCancel: (invite: Row) => Promise<unknown>;
  getLink: (invite: Row) => Promise<string>;
};

/** People who were invited and haven't joined, under the members. */
export function InvitedList<Row extends InviteRow>({ invites, ...rest }: { invites: Row[] } & Context<Row>) {
  return (
    <ul className="divide-y divide-border">
      {invites.map((invite) => (
        <InvitedRow key={invite.inviteId} invite={invite} {...rest} />
      ))}
    </ul>
  );
}

function InvitedRow<Row extends InviteRow>({
  invite,
  role,
  emailOn,
  about,
  onSetRole,
  onResend,
  onCancel,
  getLink,
}: { invite: Row } & Context<Row>) {
  const [saving, setSaving] = useState<InviteRole | null>(null);
  const [busy, setBusy] = useState<"resend" | "cancel" | null>(null);
  const [blockedLink, setBlockedLink] = useState<string | null>(null);

  const line = inviteLine(invite, emailOn);
  const can = inviteActions(role, invite, emailOn);
  const { name, lines } = about?.(invite) ?? { name: invite.email, lines: [] };

  const run = (what: "resend" | "cancel", change: Promise<unknown>) => {
    setBusy(what);
    setBlockedLink(null);
    void change.catch(() => {}).finally(() => setBusy(null));
  };

  return (
    <PersonRow
      name={name}
      badge={line.badge}
      detail={
        <>
          {lines.map((text, index) => (
            <div key={index}>{text}</div>
          ))}
          <Standing line={line} />
        </>
      }
      role={
        onSetRole && can.roles.length > 0 ? (
          <RolePicker
            label={`Role for ${invite.email}`}
            value={saving ?? invite.role}
            roles={can.roles}
            saving={saving !== null}
            disabled={busy !== null}
            onChange={(next) => {
              setSaving(next);
              void onSetRole(invite, next)
                .catch(() => {})
                .finally(() => setSaving(null));
            }}
          />
        ) : (
          ROLE_LABELS[invite.role]
        )
      }
      actions={
        can.cancel ? (
          <>
            {can.resend && (
              <Button
                variant="ghost"
                size="sm"
                disabled={busy !== null || line.tone === "busy"}
                aria-label={`${can.resend} the invite for ${invite.email}`}
                onClick={() => run("resend", onResend(invite))}
              >
                {can.resend}
              </Button>
            )}
            {can.copyLink && <CopyInviteLink getLink={() => getLink(invite)} onBlocked={setBlockedLink} />}
            <Button
              variant="ghost"
              size="sm"
              disabled={busy !== null}
              aria-label={`Cancel the invite for ${invite.email}`}
              onClick={() => run("cancel", onCancel(invite))}
            >
              {busy === "cancel" ? "Cancelling…" : "Cancel"}
            </Button>
          </>
        ) : (
          <RowNote>Only an owner can change this invite.</RowNote>
        )
      }
    >
      {blockedLink && <InviteLinkResult url={blockedLink} className="px-0 pt-1 pb-0" />}
    </PersonRow>
  );
}

const TONES: Record<InviteLine["tone"], string> = {
  plain: "",
  busy: "",
  warning: "text-amber-700 dark:text-amber-400",
};

function Standing({ line }: { line: InviteLine }) {
  return (
    <span className={cn("flex items-start gap-1.5", TONES[line.tone])}>
      {line.tone === "busy" && <IconLoader2 size={14} className="mt-0.5 shrink-0 animate-spin" />}
      {line.tone === "warning" && <IconAlertTriangleFilled size={14} className="mt-0.5 shrink-0" />}
      <span>{line.text}</span>
    </span>
  );
}
