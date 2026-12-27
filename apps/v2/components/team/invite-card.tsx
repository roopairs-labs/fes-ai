"use client";

import { IconLoader2 } from "@tabler/icons-react";

import { FesLogo } from "@/components/fes-logo";
import { Button } from "@/components/ui/button";
import {
  displayInviteEmail,
  inviteFace,
  ROLE_LABELS,
  type InviteAction,
  type InvitePreview,
  type InviteState,
} from "@/lib/team-access";

export type AuthPanel = "sign-in" | "sign-up";

/* The invite page's face for each state, presentational so tests render
   every one. invite-accept.tsx supplies the state and the handlers. */
export function InviteCard({
  state,
  preview,
  signedIn = false,
  accountEmail = null,
  confirmed = true,
  busy = false,
  error = null,
  onAccept,
  onSignIn,
  onSignOut,
  onContinue,
  onRetry,
}: {
  state: InviteState;
  preview: InvitePreview | null | undefined;
  signedIn?: boolean;
  /** The signed-in person's own email. */
  accountEmail?: string | null;
  /** False while Accept can't work yet: Convex hasn't confirmed the sign-in. */
  confirmed?: boolean;
  busy?: boolean;
  error?: string | null;
  onAccept: () => void;
  /** Opens the auth dialog on this panel. */
  onSignIn: (panel: AuthPanel) => void;
  onSignOut: () => void;
  onContinue: () => void;
  onRetry?: () => void;
}) {
  const face =
    state === "loading" || state === "ready" || state === "sign_in"
      ? null
      : inviteFace(state, { signedIn, accountEmail });
  const actions: Record<InviteAction, { label: string; onPress?: () => void }> = {
    open: { label: "Open FES AI", onPress: onContinue },
    home: { label: "Go to FES AI", onPress: onContinue },
    sign_in: { label: "Sign in", onPress: () => onSignIn("sign-in") },
    switch_account: { label: "Switch account", onPress: onSignOut },
    retry: { label: "Retry", onPress: onRetry },
  };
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
              <Button onClick={onAccept} disabled={busy || !confirmed} className="mt-5 h-10 w-full">
                {busy ? "Joining" : "Accept invite"}
              </Button>
            )}
            {state === "sign_in" && (
              <>
                <p className="mt-4 text-sm text-balance text-muted-foreground">
                  Create an account with the invited email to join, or sign in if you already have one.
                </p>
                <div className="mt-4 flex w-full flex-col gap-2">
                  <Button onClick={() => onSignIn("sign-up")} className="h-10 w-full">
                    Create account
                  </Button>
                  <Button variant="ghost" onClick={() => onSignIn("sign-in")} className="h-10 w-full">
                    Sign in to accept
                  </Button>
                </div>
              </>
            )}
            {face && (
              <>
                <div className="mt-4 w-full" role={state === "accepted" ? "status" : "alert"}>
                  <h2 className="text-base font-semibold">{face.title}</h2>
                  <p className="mt-1 text-sm text-balance break-words text-muted-foreground">{face.body}</p>
                </div>
                {actions[face.action].onPress && (
                  <Button
                    variant={face.action === "home" ? "outline" : "default"}
                    onClick={actions[face.action].onPress}
                    className="mt-4 h-10 w-full"
                  >
                    {actions[face.action].label}
                  </Button>
                )}
              </>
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
