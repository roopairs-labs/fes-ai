"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { useClerk, useUser } from "@clerk/nextjs";
import { useMutation, useQueries, type RequestForQueries } from "convex/react";

import { AuthModal } from "@/components/auth/auth-modal";
import { AuthPanels, type AuthMode } from "@/components/auth/auth-panels";
import { useOfflineHint } from "@/lib/connection-hint";
import { makeInvitedAccount } from "@/lib/invited-account";
import {
  inviteState,
  inviteStateForAcceptError,
  teamErrorText,
  type InvitePreview,
  type InviteState,
} from "@/lib/team-access";
import { teamApi } from "@/lib/team-api";
import { InviteCard } from "./invite-card";

/** How long an answer may take before the page says it is slow. */
const SLOW_MS = 8_000;

/** /invite/<token>. Someone new makes their account here and goes straight
 *  into the workspace; someone with an account signs in and accepts. The
 *  server checks the token, the expiry and the confirmed email again. */
export function InviteAccept({ token }: { token: string }) {
  const { user } = useUser();
  const { signOut } = useClerk();
  /* Kept out here because everything below starts over with each account, and
     Clerk drops the account before it knows if signing out worked. */
  const [createdUserId, setCreatedUserId] = useState<string | null>(null);
  const [signOutFailed, setSignOutFailed] = useState(false);
  const [hadFocus, setHadFocus] = useState(false);

  const switchAccount = async () => {
    setSignOutFailed(false);
    try {
      await signOut({ redirectUrl: `/invite/${encodeURIComponent(token)}` });
    } catch {
      setSignOutFailed(true);
    }
  };

  /* A new face takes away the form or button that had the focus. Once
     something here has had it, the next button takes it over. */
  return (
    <div className="contents" onFocus={() => setHadFocus(true)}>
      <InviteForAccount
        key={JSON.stringify([token, user?.id, user?.primaryEmailAddressId])}
        token={token}
        createdHere={!!user && user.id === createdUserId}
        onCreated={setCreatedUserId}
        autoFocus={hadFocus}
        signOutFailed={signOutFailed}
        onSignOut={() => void switchAccount()}
      />
    </div>
  );
}

function InviteForAccount({
  token,
  createdHere,
  onCreated,
  autoFocus,
  signOutFailed,
  onSignOut,
}: {
  token: string;
  /** The account was made on this page, for this invite: no Accept to press. */
  createdHere: boolean;
  onCreated: (userId: string) => void;
  autoFocus: boolean;
  signOutFailed: boolean;
  onSignOut: () => void;
}) {
  const { isSignedIn, user } = useUser();
  const router = useRouter();
  const requests = useMemo<RequestForQueries>(
    () => ({ preview: { query: teamApi.previewInvite, args: { token } } }),
    [token],
  );
  const result = useQueries(requests).preview as InvitePreview | null | Error | undefined;
  const preview = result instanceof Error ? undefined : result;
  const offline = useOfflineHint();
  const [slow, setSlow] = useState(false);
  /* Only time with a connection counts: an outage has its own message, and
     the answer gets its full time again after one. */
  useEffect(() => {
    if (offline) return;
    const id = setTimeout(() => setSlow(true), SLOW_MS);
    return () => {
      clearTimeout(id);
      setSlow(false);
    };
  }, [offline]);

  const accept = useMutation(teamApi.acceptInvite);
  const [accepting, setAccepting] = useState(false);
  const [accepted, setAccepted] = useState(false);
  const [acceptFailure, setAcceptFailure] = useState<InviteState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<AuthMode>("sign-up");
  /* Every opening is a new dialog, so it starts on sign-in and not on the
     panel the last visit ended on. */
  const [dialog, setDialog] = useState({ opening: 0, open: false });

  const state = inviteState({
    preview,
    signedIn: isSignedIn,
    accepted,
    unavailable: result instanceof Error || slow || (offline && preview === undefined),
    acceptFailure,
    signOutFailed,
  });

  const join = useCallback(async () => {
    setAccepting(true);
    setError(null);
    try {
      await accept({ token });
      setAccepted(true);
      router.replace("/");
    } catch (err) {
      const face = inviteStateForAcceptError(err);
      if (face) setAcceptFailure(face);
      else setError(teamErrorText(err, "Couldn't accept. Try again."));
    } finally {
      setAccepting(false);
    }
  }, [accept, router, token]);

  const joinsItself = createdHere && state === "ready";
  useEffect(() => {
    if (joinsItself) void join();
  }, [joinsItself, join]);

  return (
    <>
      <InviteCard
        /* The invite can turn up as used before the answer to Accept does. */
        state={accepting ? "accepted" : state}
        preview={preview}
        signedIn={isSignedIn}
        accountEmail={user?.primaryEmailAddress?.emailAddress}
        joining={accepting || accepted || (createdHere && !error)}
        offline={offline}
        autoFocus={autoFocus}
        error={error}
        onAccept={() => void join()}
        onSignIn={() => setDialog(({ opening }) => ({ opening: opening + 1, open: true }))}
        onSignOut={onSignOut}
        onContinue={() => router.push("/")}
        onRetry={() => (signOutFailed ? onSignOut() : window.location.reload())}
      >
        {/* Nothing to do when a form is done: this page follows who is signed in. */}
        <AuthPanels
          mode={mode}
          onModeChange={setMode}
          onDone={() => {}}
          invitedEmail={preview?.email}
          makeAccount={preview?.emailProven ? (form) => makeInvitedAccount(token, form) : undefined}
          onCreated={onCreated}
        />
      </InviteCard>
      <AuthModal
        key={dialog.opening}
        open={dialog.open}
        onOpenChange={(open) => setDialog((prev) => ({ ...prev, open }))}
      />
    </>
  );
}
