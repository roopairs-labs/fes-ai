"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { useClerk, useUser } from "@clerk/nextjs";
import { useConvexAuth, useMutation, useQueries, type RequestForQueries } from "convex/react";

import { AuthModal } from "@/components/auth/auth-modal";
import { inviteState, type InvitePreview } from "@/lib/team-access";
import { teamApi } from "@/lib/team-api";
import { InviteCard } from "./invite-card";

/** /invite/<token>: preview, sign in if needed, then an explicit Accept.
 *  The server checks the token, expiry and the verified email again. */
export function InviteAccept({ token }: { token: string }) {
  const { isAuthenticated, isLoading } = useConvexAuth();
  const { user } = useUser();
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

  const emails = (user?.emailAddresses ?? [])
    .filter((address) => address.verification?.status === "verified")
    .map((address) => address.emailAddress);
  const unavailable = result instanceof Error || slow;
  const state =
    isLoading && !unavailable
      ? "loading"
      : inviteState({ preview, signedIn: isAuthenticated, userEmails: emails, accepted, unavailable });

  return (
    <>
      <InviteCard
        state={state}
        preview={preview}
        busy={busy}
        error={error}
        onAccept={() => {
          setBusy(true);
          setError(null);
          accept({ token })
            .then(() => setAccepted(true))
            .catch((err: unknown) => setError(err instanceof Error ? err.message : "Couldn't accept. Try again."))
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
