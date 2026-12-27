"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useUser } from "@clerk/nextjs";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";
import { useConvexAuth, useMutation, useQueries, type RequestForQueries } from "convex/react";

import { AuthModal } from "@/components/auth/auth-modal";
import { Button } from "@/components/ui/button";
import { accessGate, ME_TIMEOUT_MS, teamErrorText, type AccessMe, type OpenInvite } from "@/lib/team-access";
import { teamApi } from "@/lib/team-api";
import { WorkspaceModulesProvider } from "@/lib/workspace-modules";
import { TeamAccessContext } from "@/lib/team-context";
import { AccessGateView, BetaLanding, GateFrame, RequestAccessScreen } from "./access-gate";
import { AccountLine } from "./account-line";
import { InviteOffer } from "./invite-offer";

function LandingWithAuth() {
  const [authMode, setAuthMode] = useState<"sign-in" | "sign-up" | null>(null);
  return (
    <>
      <BetaLanding onRequestAccess={() => setAuthMode("sign-up")} onSignIn={() => setAuthMode("sign-in")} />
      {authMode && (
        <AuthModal
          key={authMode}
          open
          initialMode={authMode}
          onOpenChange={(open) => {
            if (!open) setAuthMode(null);
          }}
        />
      )}
    </>
  );
}

/** The quiet way past an invite. None for someone who was turned down: there
 *  is no form for them to go to. */
function wayPastInvite(request: AccessMe["pendingRequest"]): string | null {
  if (request?.status === "denied") return null;
  return request?.status === "pending" ? "See your access request" : "Request access instead";
}

/** Someone signed in without a seat: the workspaces they're invited to, or the
 *  request form. One frame holds both, so the button that goes from one to the
 *  other stays where it is and keeps the focus. */
function NoSeat({ me, syncUrl }: { me: AccessMe; syncUrl: boolean }) {
  const requestAccess = useMutation(teamApi.requestAccess);
  const accept = useMutation(teamApi.acceptInvite);
  const { user } = useUser();
  const [joining, setJoining] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /* Where they were when they passed on their invites. Only the request form
     has an address of its own, so going back returns them to theirs. */
  const [cameFrom, setCameFrom] = useState<string | null>(null);
  const invites = me.invites ?? [];
  const offering = invites.length > 0 && cameFrom === null;
  const wayBack = invites.length > 1 ? "Back to your invites" : "Back to your invite";
  const otherWay = offering ? wayPastInvite(me.pendingRequest) : invites.length > 0 ? wayBack : null;

  const switchFace = () => {
    const { pathname, search, hash } = window.location;
    setError(null);
    setCameFrom(offering ? pathname + search + hash : null);
    if (syncUrl) window.history.replaceState(null, "", cameFrom ?? "/request-access");
  };

  /* Once the seat exists the next `me` opens the app in place of this. */
  const join = async ({ inviteId, workspaceName }: OpenInvite) => {
    setJoining(inviteId);
    setError(null);
    try {
      await accept({ inviteId: inviteId as Id<"invites"> });
    } catch (err) {
      setError(`Couldn't join ${workspaceName}. ${teamErrorText(err, "Try again.")}`);
      setJoining(null);
    }
  };

  return (
    <GateFrame>
      {offering ? (
        <InviteOffer invites={invites} joining={joining} onJoin={(invite) => void join(invite)} />
      ) : (
        <RequestAccessScreen
          me={me}
          defaultName={user?.fullName ?? ""}
          onSubmit={async (args) => {
            await requestAccess(args);
          }}
        />
      )}
      <div role="alert" className="text-center text-sm text-balance break-words text-destructive">
        {error && <p className="mt-3">{error}</p>}
      </div>
      {otherWay && (
        <Button variant="ghost" onClick={switchFace} className="mt-2 h-10 w-full">
          {otherWay}
        </Button>
      )}
      <AccountLine />
    </GateFrame>
  );
}

/** Wraps the shell: reads `me` once, shares it, and swaps the app for the
 *  landing page, an invite or the request form when the deployment is invite
 *  only. The server still refuses non-members on every call; this is the face. */
export function AccessGate({
  pathname,
  children,
  syncUrl = true,
}: {
  pathname: string;
  children: ReactNode;
  /** Keep the URL on /request-access for the request face (the shell).
   *  Shared links pass false: they stay on their own URL. */
  syncUrl?: boolean;
}) {
  const { isLoading } = useConvexAuth();
  /* useQueries hands a failure back instead of throwing it into the render,
     so the gate can display a retry screen rather than mounting the app. */
  const requests = useMemo<RequestForQueries>(() => ({ me: { query: teamApi.me, args: {} } }), []);
  const result = useQueries(requests).me as AccessMe | Error | undefined;
  const failed = result instanceof Error;
  const me = failed ? undefined : result;
  /* Every wait gets the full limit. Signing out starts a new one, often long
     after the page opened, and must not begin on the error screen. */
  const waiting = accessGate(me, { authLoading: isLoading, failed }) === "loading";
  const [timedOut, setTimedOut] = useState(false);
  useEffect(() => {
    if (!waiting) return;
    const id = setTimeout(() => setTimedOut(true), ME_TIMEOUT_MS);
    return () => {
      clearTimeout(id);
      setTimedOut(false);
    };
  }, [waiting]);
  /* Fails closed: loading, then "Couldn't check your access" on an error
     or timeout. The shell mounts only once this fresh answer says public
     or member; nothing cached from an earlier visit counts. */
  const state = accessGate(me, { authLoading: isLoading, failed, timedOut });

  /* /request-access is the URL of the request face; a member who lands on
     it goes home. replaceState: neither hop is a page worth going back to. */
  useEffect(() => {
    if (!syncUrl) return;
    if (state === "request_access" && pathname !== "/request-access") {
      window.history.replaceState(null, "", "/request-access");
    } else if (state === "open" && pathname === "/request-access" && me?.member) {
      window.history.replaceState(null, "", "/");
    }
  }, [syncUrl, state, pathname, me?.member]);

  return (
    <TeamAccessContext.Provider value={me}>
      <AccessGateView
        state={state}
        landing={<LandingWithAuth />}
        requestAccess={me ? <NoSeat me={me} syncUrl={syncUrl} /> : null}
        onRetry={() => window.location.reload()}
      >
        <WorkspaceModulesProvider>{children}</WorkspaceModulesProvider>
      </AccessGateView>
    </TeamAccessContext.Provider>
  );
}

/** Shared chat links: in invite only mode only members read them. A
 *  signed-out visitor gets the private beta landing page; a signed-in
 *  non-member gets their invites or the request form. Nothing mounts (no share
 *  query runs) until `me` says so; the backend refuses non-members either way. */
export function ShareAccessGate({ children }: { children: ReactNode }) {
  return (
    <AccessGate pathname="" syncUrl={false}>
      {children}
    </AccessGate>
  );
}
