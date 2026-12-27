"use client";

import type { ReactNode } from "react";
import { IconLoader2 } from "@tabler/icons-react";

import { FesLogo } from "@/components/fes-logo";
import { Button } from "@/components/ui/button";
import {
  inviteFace,
  inviteLine,
  type InviteAction,
  type InvitePreview,
  type InviteState,
} from "@/lib/team-access";

/* The invite page's face for each state, presentational so tests render
   every one. invite-accept.tsx supplies the state, the handlers and the
   forms. */
export function InviteCard({
  state,
  preview,
  signedIn = false,
  accountEmail = null,
  joining = false,
  offline = false,
  autoFocus = false,
  error = null,
  children,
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
  joining?: boolean;
  /** No connection: joining waits for it. */
  offline?: boolean;
  /** Whether a face that comes up puts the focus on its button. */
  autoFocus?: boolean;
  error?: string | null;
  /** The forms, for a valid invite opened signed out. */
  children?: ReactNode;
  onAccept: () => void;
  onSignIn: () => void;
  onSignOut: () => void;
  onContinue: () => void;
  onRetry?: () => void;
}) {
  const face =
    state === "loading" ||
    state === "sign_in" ||
    state === "confirming" ||
    state === "ready" ||
    state === "accepted"
      ? null
      : inviteFace(state, { signedIn, accountEmail, invitedEmail: preview?.email });
  const named = !!preview && state !== "missing";
  const FaceTitle = named ? "h2" : "h1";
  const waitsForConnection = offline && (joining || state === "confirming");
  const actions: Record<InviteAction, { label: string; onPress?: () => void }> = {
    open: { label: "Open FES AI", onPress: onContinue },
    home: { label: "Go to FES AI", onPress: onContinue },
    sign_in: { label: "Sign in", onPress: onSignIn },
    switch_account: { label: "Switch account", onPress: onSignOut },
    retry: { label: "Retry", onPress: onRetry },
  };
  return (
    <main className="flex min-h-dvh w-full items-center justify-center bg-background px-5 py-10">
      <div className="flex w-full max-w-sm flex-col items-center text-center">
        <FesLogo size={36} />
        {state === "loading" ? (
          <IconLoader2 size={20} className="mt-6 animate-spin text-muted-foreground" aria-label="Loading" />
        ) : (
          <>
            {named && (
              <>
                <h1 className="mt-4 text-xl font-semibold tracking-tight">Join {preview.workspaceName}</h1>
                <p className="mt-1 text-sm text-balance text-muted-foreground">
                  {inviteLine(preview.inviterName, preview.role)}
                </p>
              </>
            )}
            {state === "sign_in" && <div className="mt-5 w-full text-left">{children}</div>}
            {(state === "confirming" || state === "ready" || state === "accepted") && (
              <>
                <Button
                  onClick={onAccept}
                  disabled={joining || state !== "ready"}
                  focusableWhenDisabled
                  autoFocus={autoFocus}
                  className="mt-5 h-10 w-full aria-disabled:opacity-50"
                >
                  {joining && <IconLoader2 className="animate-spin" />}
                  {joining ? "Joining" : "Accept invite"}
                </Button>
                <p
                  role="status"
                  className={waitsForConnection ? "mt-3 text-sm text-balance text-muted-foreground" : "sr-only"}
                >
                  {waitsForConnection
                    ? `You're offline. ${joining ? "You'll join as soon as" : "You can accept once"} you're back online.`
                    : joining && `Joining ${preview?.workspaceName}`}
                </p>
                {accountEmail && (
                  <p className="mt-3 text-xs break-all text-muted-foreground">Signed in as {accountEmail}</p>
                )}
              </>
            )}
            {face && (
              <>
                <div className="mt-4 w-full" role="alert">
                  <FaceTitle className="text-base font-semibold">{face.title}</FaceTitle>
                  <p className="mt-1 text-sm text-balance break-words text-muted-foreground">{face.body}</p>
                </div>
                {actions[face.action].onPress && (
                  <Button
                    variant={face.action === "home" ? "outline" : "default"}
                    onClick={actions[face.action].onPress}
                    autoFocus={autoFocus}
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
    </main>
  );
}
