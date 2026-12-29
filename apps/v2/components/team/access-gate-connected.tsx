"use client";

import { useContext, useEffect, useState, type ReactNode } from "react";
import { useUser } from "@clerk/nextjs";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";
import { useConvex, useConvexAuth, useMutation, useQueries, type RequestForQueries } from "convex/react";

import { AuthModal } from "@/components/auth/auth-modal";
import { Button } from "@/components/ui/button";
import { billingLoadingMessage } from "@/lib/billing-loading";
import { sendOnceConfirmed, useConfirmEmail } from "@/lib/confirm-email";
import { useOfflineHint } from "@/lib/connection-hint";
import { useDeploymentFeatures } from "@/lib/deployment-features";
import { accessGate, ME_TIMEOUT_MS, teamErrorText, type AccessMe, type OpenInvite } from "@/lib/team-access";
import { teamApi } from "@/lib/team-api";
import { WorkspaceModulesProvider } from "@/lib/workspace-modules";
import { SignOutContext, TeamAccessContext } from "@/lib/team-context";
import { AccessGateView, BetaLanding, GateError, GateFrame, RequestAccessScreen } from "./access-gate";
import { AccountLine } from "./account-line";
import { HostSessionEnded } from "./host-session-ended";
import { InviteOffer } from "./invite-offer";
import { SeatEnded } from "./seat-ended";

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

const SENT = ["pending", "denied", "invite_ended"];

/** The quiet way to the request they sent, or to the form. There is none once
 *  we answered with an invite: that's one of the invites they see. */
function wayToRequest(request: AccessMe["pendingRequest"]): string | null {
  if (request?.status === "invited") return null;
  return request && SENT.includes(request.status) ? "See your access request" : "Request access instead";
}

/** The way back from there, if there is something to go back to. */
function wayBack(invites: number, endedSeat: AccessMe["endedSeat"]): string | null {
  if (invites > 0) return invites > 1 ? "Back to your invites" : "Back to your invite";
  return endedSeat ? "Back" : null;
}

/** Someone signed in without a seat: the workspaces they're invited to, word
 *  that their last seat ended, or the request form. One frame holds them all,
 *  so the button to the form and back stays where it is and keeps the focus. */
function NoSeat({ me, syncUrl }: { me: AccessMe; syncUrl: boolean }) {
  const requestAccess = useMutation(teamApi.requestAccess);
  const askAgain = useMutation(teamApi.askAgain);
  const accept = useMutation(teamApi.acceptInvite);
  const { user } = useUser();
  const offline = useOfflineHint();
  const { inviteEmail } = useDeploymentFeatures();
  const [joining, setJoining] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /* What they passed on to ask for access instead, and where they were. Only
     the request form has an address of its own, so going back returns them to
     theirs. An invite that comes after that is news, and shows. */
  const [passed, setPassed] = useState<{ on: "invites" | "ended"; from: string } | null>(null);
  const invites = me.invites ?? [];
  const { endedSeat } = me;
  /* A request decided before they had that seat is an old story. */
  const request = endedSeat && me.pendingRequest?.status !== "pending" ? null : me.pendingRequest;
  /* Our yes comes as an invite, so it shows even to someone who passed on another. */
  const passing = passed?.on === "invites" && request?.status !== "invited";
  const face = invites.length > 0 && !passing ? "invites" : endedSeat && !passed ? "ended" : "request";
  const otherWay = face === "request" ? wayBack(invites.length, endedSeat) : wayToRequest(request);

  const switchFace = () => {
    const { pathname, search, hash } = window.location;
    const from = passed?.from ?? pathname + search + hash;
    setError(null);
    setPassed(face === "request" ? null : { on: face, from });
    if (syncUrl) window.history.replaceState(null, "", face === "request" ? from : "/request-access");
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
      {face === "invites" ? (
        <InviteOffer invites={invites} joining={joining} offline={offline} onJoin={(invite) => void join(invite)} />
      ) : face === "ended" && endedSeat ? (
        <SeatEnded workspaceName={endedSeat.workspaceName} />
      ) : (
        <RequestAccessScreen
          me={{ ...me, pendingRequest: request }}
          defaultName={user?.fullName ?? ""}
          onSubmit={async (args) => {
            await sendOnceConfirmed(() => requestAccess(args));
          }}
          onAskAgain={() => askAgain({})}
          emailOn={inviteEmail}
          offline={offline}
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

const askMe = (): RequestForQueries => ({ me: { query: teamApi.me, args: {} } });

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
  const { isLoading, isAuthenticated } = useConvexAuth();
  const { leaving, signOut, stay } = useContext(SignOutContext);
  const refused = leaving === "refused";
  /* From the moment they press Log out there is nothing left to show them. */
  const authLoading = isLoading || leaving === "asking";
  /* useQueries keeps its last answer for as long as it gets the same object, so
     each connection has its own. */
  const client = useConvex();
  const [asking, setAsking] = useState(() => ({ client, requests: askMe() }));
  if (asking.client !== client) setAsking({ client, requests: askMe() });
  /* It hands a failure back instead of throwing it into the render, so the gate
     can display a retry screen rather than mounting the app. */
  const result = useQueries(asking.requests).me as AccessMe | Error | undefined;
  /* Asked for along with `me`, so that the landing page's sign-up form comes up
     with it. */
  useDeploymentFeatures();
  const failed = result instanceof Error;
  const answer = failed ? undefined : result;
  /* Signing out counts at once. Our server may not have heard of it yet, and
     until it has, its last answer is still about them. */
  const me: AccessMe | undefined =
    answer?.signedIn && !isAuthenticated
      ? { signedIn: false, mode: answer.mode, member: null, pendingRequest: null }
      : answer;
  useConfirmEmail(!!me && me.mode === "invite_only" && me.signedIn && !me.member && me.email === null);
  /* What they wait for, if anything. Every wait gets the full limit. Signing
     out starts a new one, often long after the page opened, and must not begin
     on the error screen. */
  const loading = !refused && accessGate(me, { authLoading, failed }) === "loading";
  const waiting = loading && (me && !authLoading ? "address" : "me");
  const [ranOut, setRanOut] = useState<typeof waiting>(false);
  useEffect(() => {
    if (!waiting) return;
    const id = setTimeout(() => setRanOut(waiting), ME_TIMEOUT_MS);
    return () => {
      clearTimeout(id);
      setRanOut(false);
    };
  }, [waiting]);
  const timedOut = waiting !== false && ranOut === waiting;
  /* Fails closed: loading, then "Couldn't check your access" on an error
     or timeout. The shell mounts only once this fresh answer says public
     or member; nothing cached from an earlier visit counts. */
  const state = accessGate(me, { authLoading, failed, timedOut });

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

  if (refused) {
    return (
      <GateError
        title="Couldn't sign you out"
        detail="You're still signed in. Check your connection and try again."
        onRetry={() => signOut("/")}
      >
        <Button variant="ghost" onClick={stay} className="mt-2 h-10 w-full">
          Stay signed in
        </Button>
      </GateError>
    );
  }

  if (me?.endedHostApp && !authLoading) {
    return (
      <GateFrame>
        <HostSessionEnded app={me.endedHostApp} />
      </GateFrame>
    );
  }

  return (
    <TeamAccessContext.Provider value={me}>
      <AccessGateView
        state={state}
        loadingMessage={billingLoadingMessage(pathname)}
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
