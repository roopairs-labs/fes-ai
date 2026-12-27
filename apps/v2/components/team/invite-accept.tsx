"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { ConvexError } from "convex/values";
import { useClerk, useUser } from "@clerk/nextjs";
import { useConvexAuth, useMutation, useQueries, type RequestForQueries } from "convex/react";

import { AuthModal } from "@/components/auth/auth-modal";
import { inviteState, inviteStateForAcceptError, type InvitePreview, type InviteState } from "@/lib/team-access";
import { teamApi } from "@/lib/team-api";
import { InviteCard } from "./invite-card";

/** /invite/<token>: preview, sign in if needed, then an explicit Accept.
 *  The server checks the token, expiry and the verified email again. */
export function InviteAccept({ token }: { token: string }) {
  const { user } = useUser();
  return <InviteForAccount key={JSON.stringify([token, user?.id, user?.primaryEmailAddressId])} token={token} />;
}

function InviteForAccount({ token }: { token: string }) {
  const { isAuthenticated, isLoading } = useConvexAuth();
  const { signOut } = useClerk();
  const router = useRouter();
  const requests = useMemo<RequestForQueries>(
    () => ({ preview: { query: teamApi.previewInvite, args: { token } } }),
    [token],
  );
  const result = useQueries(requests).preview as InvitePreview | null | Error | undefined;
  const preview = result instanceof Error ? undefined : result;
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const id = setTimeout(() => setSlow(true), 8000);
    return () => clearTimeout(id);
  }, []);
  const accept = useMutation(teamApi.acceptInvite);
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const [acceptFailure, setAcceptFailure] = useState<InviteState | null>(null);

  const unavailable = result instanceof Error || slow;
  const state =
    isLoading && !unavailable
      ? "loading"
      : inviteState({ preview, signedIn: isAuthenticated, accepted, unavailable, acceptFailure });

  return (
    <>
      <InviteCard
        state={state}
        preview={preview}
        signedIn={isAuthenticated}
        busy={busy}
        error={error}
        onAccept={() => {
          setBusy(true);
          setError(null);
          accept({ token })
            .then(() => setAccepted(true))
            .catch((err: unknown) => {
              const face = inviteStateForAcceptError(err);
              if (face) setAcceptFailure(face);
              else setError(err instanceof ConvexError && typeof err.data?.message === "string"
                ? err.data.message : "Couldn't accept. Try again.");
            })
            .finally(() => setBusy(false));
        }}
        onSignIn={() => setSigningIn(true)}
        onSignOut={() => void signOut({ redirectUrl: `/invite/${encodeURIComponent(token)}` })}
        onContinue={() => router.push("/")}
      />
      <AuthModal open={signingIn} onOpenChange={setSigningIn} />
    </>
  );
}
