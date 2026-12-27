"use client";

import { IconLoader2 } from "@tabler/icons-react";

import { FesLogo } from "@/components/fes-logo";
import { Button } from "@/components/ui/button";
import {
  displayInviteEmail,
  INVITE_COPY,
  ROLE_LABELS,
  USED_SIGNED_IN_BODY,
  type InvitePreview,
  type InviteState,
} from "@/lib/team-access";

/* The invite page's face for each state, presentational so tests render
   every one. invite-accept.tsx supplies the state and the handlers. */
export function InviteCard({
  state,
  preview,
  signedIn = false,
  busy = false,
  error = null,
  onAccept,
  onSignIn,
  onSignOut,
  onContinue,
}: {
  state: InviteState;
  preview: InvitePreview | null | undefined;
  signedIn?: boolean;
  busy?: boolean;
  error?: string | null;
  onAccept: () => void;
  onSignIn: () => void;
  onSignOut: () => void;
  onContinue: () => void;
}) {
  const usedSignedIn = state === "used" && signedIn;
  return (
    <div className="flex min-h-dvh w-full items-center justify-center bg-background px-5 py-10">
      <div className="flex w-full max-w-sm flex-col items-center text-center">
        <FesLogo size={36} />
        {state === "loading" ? (
          <IconLoader2 size={20} className="mt-6 animate-spin text-muted-foreground" aria-label="Loading" />
        ) : (
          <>
            {preview && state !== "missing" && (
              <>
                <h1 className="mt-4 text-xl font-semibold tracking-tight">Join {preview.workspaceName}</h1>
                <dl className="mt-4 w-full divide-y divide-border rounded-lg border border-border text-left text-sm">
                  <div className="flex justify-between gap-3 px-4 py-2.5">
                    <dt className="text-muted-foreground">Invited email</dt>
                    <dd data-invite-email>{displayInviteEmail(preview.email)}</dd>
                  </div>
                  <div className="flex justify-between gap-3 px-4 py-2.5">
                    <dt className="text-muted-foreground">Role</dt>
                    <dd>{ROLE_LABELS[preview.role]}</dd>
                  </div>
                </dl>
              </>
            )}
            {state === "ready" && (
              <Button onClick={onAccept} disabled={busy} className="mt-5 h-10 w-full">
                {busy ? "Joining" : "Accept invite"}
              </Button>
            )}
            {state === "sign_in" && (
              <>
                <p className="mt-4 text-sm text-muted-foreground">Sign in or sign up with the invited email to accept.</p>
                <Button onClick={onSignIn} className="mt-4 h-10 w-full">
                  Sign in to accept
                </Button>
              </>
            )}
            {state !== "ready" && state !== "sign_in" && (
              <div className="mt-4" role={state === "accepted" ? "status" : "alert"}>
                <h2 className="text-base font-semibold">{INVITE_COPY[state].title}</h2>
                <p className="mt-1 text-sm text-muted-foreground">
                  {usedSignedIn ? USED_SIGNED_IN_BODY : INVITE_COPY[state].body}
                </p>
              </div>
            )}
            {state === "used" && !signedIn && (
              <Button onClick={onSignIn} className="mt-4 h-10 w-full">
                Sign in
              </Button>
            )}
            {state === "wrong_email" && (
              <Button variant="outline" onClick={onSignOut} className="mt-4 h-10 w-full">
                Sign out
              </Button>
            )}
            {(state === "accepted" || usedSignedIn) && (
              <Button onClick={onContinue} className="mt-4 h-10 w-full">
                Open FES AI
              </Button>
            )}
            {error && (
              <p role="alert" className="mt-3 text-sm text-destructive">
                {error}
              </p>
            )}
          </>
        )}
      </div>
    </div>
  );
}
