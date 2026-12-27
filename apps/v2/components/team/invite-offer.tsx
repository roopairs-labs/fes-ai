"use client";

import type { ComponentProps } from "react";

import { FesLogo } from "@/components/fes-logo";
import { Button } from "@/components/ui/button";
import { inviteLine, type OpenInvite } from "@/lib/team-access";
import { cn } from "@/lib/utils";
import { OfflineNote } from "./offline-note";

/* Keeps the focus while it waits, so whoever pressed it is still there if the
   join fails. */
function JoinButton({ className, ...props }: ComponentProps<typeof Button>) {
  return (
    <Button
      focusableWhenDisabled
      className={cn("data-disabled:pointer-events-none data-disabled:opacity-50", className)}
      {...props}
    />
  );
}

/** The workspaces someone was invited to, for when they sign in without the
 *  link. A person holds one seat, so with several invites they pick one. */
export function InviteOffer({
  invites,
  joining,
  offline = false,
  onJoin,
}: {
  invites: OpenInvite[];
  /** The invite being accepted, by id. */
  joining: string | null;
  /** The connection is down. A join waits, and goes through when it's back. */
  offline?: boolean;
  onJoin: (invite: OpenInvite) => void;
}) {
  const [first] = invites;
  const busy = joining !== null;
  return (
    <div className="flex flex-col items-center text-center">
      <FesLogo size={36} />
      {invites.length === 1 ? (
        <>
          <h1 className="mt-4 max-w-full text-xl font-semibold tracking-tight text-balance break-words">
            Join {first.workspaceName}
          </h1>
          <p className="mt-1 max-w-full text-sm text-balance break-words text-muted-foreground">
            {inviteLine(first.inviterName, first.role)}
          </p>
          <JoinButton disabled={busy} onClick={() => onJoin(first)} className="mt-5 h-10 w-full">
            <span className="truncate">{busy ? "Joining" : `Join ${first.workspaceName}`}</span>
          </JoinButton>
        </>
      ) : (
        <>
          <h1 className="mt-4 text-xl font-semibold tracking-tight">Choose a workspace</h1>
          <p className="mt-1 text-sm text-balance text-muted-foreground">
            You have {invites.length} invites. You can be in one workspace at a time.
          </p>
          <ul className="mt-5 w-full divide-y divide-border rounded-lg border border-border text-left text-sm">
            {invites.map((invite) => {
              const label = joining === invite.inviteId ? "Joining" : "Join";
              return (
                <li key={invite.inviteId} className="flex items-center gap-3 px-4 py-3">
                  <div className="min-w-0 flex-1 break-words">
                    <p className="font-medium">{invite.workspaceName}</p>
                    <p className="mt-0.5 text-xs text-balance text-muted-foreground">
                      {inviteLine(invite.inviterName, invite.role)}
                    </p>
                  </div>
                  <JoinButton
                    disabled={busy}
                    onClick={() => onJoin(invite)}
                    aria-label={`${label} ${invite.workspaceName}`}
                    className="w-20 coarse:h-9"
                  >
                    {label}
                  </JoinButton>
                </li>
              );
            })}
          </ul>
        </>
      )}
      <OfflineNote shown={busy && offline}>You&apos;re offline. You&apos;ll join as soon as you&apos;re back online.</OfflineNote>
    </div>
  );
}
