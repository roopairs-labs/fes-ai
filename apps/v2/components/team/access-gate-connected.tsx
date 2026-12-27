"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useUser } from "@clerk/nextjs";
import { useConvexAuth, useMutation, useQueries, type RequestForQueries } from "convex/react";

import { AuthModal } from "@/components/auth/auth-modal";
import { accessGate, ME_TIMEOUT_MS, type AccessMe } from "@/lib/team-access";
import { teamApi } from "@/lib/team-api";
import { WorkspaceModulesProvider } from "@/lib/workspace-modules";
import { TeamAccessContext } from "@/lib/team-context";
import { AccessGateView, BetaLanding, RequestAccessScreen } from "./access-gate";
import { AccountLine } from "./account-line";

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

function RequestAccessConnected({ me }: { me: AccessMe }) {
  const requestAccess = useMutation(teamApi.requestAccess);
  const { user } = useUser();
  return (
    <RequestAccessScreen
      me={me}
      defaultName={user?.fullName ?? ""}
      onSubmit={async (args) => {
        await requestAccess(args);
      }}
      accountLine={<AccountLine />}
    />
  );
}

/** Wraps the shell: reads `me` once, shares it, and swaps the app for the
 *  landing page or the request form when the deployment is invite only.
 *  The server still refuses non-members on every call; this is the face. */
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
  const waiting = isLoading || me === undefined;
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
        requestAccess={me ? <RequestAccessConnected me={me} /> : null}
        onRetry={() => window.location.reload()}
      >
        <WorkspaceModulesProvider>{children}</WorkspaceModulesProvider>
      </AccessGateView>
    </TeamAccessContext.Provider>
  );
}

/** Shared chat links: in invite only mode only members read them. A
 *  signed-out visitor gets the private beta landing page; a signed-in
 *  non-member gets the request form. Nothing mounts (no share query runs)
 *  until `me` says so; the backend refuses non-members either way. */
export function ShareAccessGate({ children }: { children: ReactNode }) {
  return (
    <AccessGate pathname="" syncUrl={false}>
      {children}
    </AccessGate>
  );
}
