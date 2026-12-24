"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useClerk, useUser } from "@clerk/nextjs";
import { useConvexAuth, useMutation, useQueries, type RequestForQueries } from "convex/react";

import { AuthModal } from "@/components/auth/auth-modal";
import { ACCESS_MODE_KEY, accessGate, type AccessMe, type AccessMode } from "@/lib/team-access";
import { teamApi } from "@/lib/team-api";
import { TeamAccessContext } from "@/lib/team-context";
import { AccessGateView, BetaLanding, RequestAccessScreen } from "./access-gate";

/* What the browser last learned about the deployment's mode, so a known
   invite only site shows a spinner instead of flashing the chat while
   `me` loads. Public sites never wait. */
function readLastMode(): AccessMode | null {
  if (typeof window === "undefined") return null;
  try {
    const value = window.localStorage.getItem(ACCESS_MODE_KEY);
    return value === "invite_only" || value === "public" ? value : null;
  } catch {
    return null;
  }
}

/* How long `me` may take before a site not known to be invite only opens
   the app anyway. */
const SLOW_ME_MS = 4000;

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
  const { signOut } = useClerk();
  const { user } = useUser();
  return (
    <RequestAccessScreen
      me={me}
      defaultName={user?.fullName ?? ""}
      onSubmit={async (args) => {
        await requestAccess(args);
      }}
      onSignOut={() => void signOut({ redirectUrl: "/" })}
    />
  );
}

/** Wraps the shell: reads `me` once, shares it, and swaps the app for the
 *  landing page or the request form when the deployment is invite only.
 *  The server still refuses non-members on every call; this is the face. */
export function AccessGate({ pathname, children }: { pathname: string; children: ReactNode }) {
  const { isLoading } = useConvexAuth();
  /* useQueries hands a failure back instead of throwing it into the render,
     so a deployment without the membership module still opens the app. */
  const requests = useMemo<RequestForQueries>(() => ({ me: { query: teamApi.me, args: {} } }), []);
  const result = useQueries(requests).me as AccessMe | Error | undefined;
  const failed = result instanceof Error;
  const me = failed ? undefined : result;
  const [lastMode] = useState(readLastMode);
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const id = setTimeout(() => setSlow(true), SLOW_ME_MS);
    return () => clearTimeout(id);
  }, []);
  const state = accessGate(me, { authLoading: isLoading, lastMode, failed, slow });

  useEffect(() => {
    if (!me) return;
    try {
      window.localStorage.setItem(ACCESS_MODE_KEY, me.mode);
    } catch {
      /* private mode: just no head start next time */
    }
  }, [me]);

  /* /request-access is the URL of the request face; a member who lands on
     it goes home. replaceState: neither hop is a page worth going back to. */
  useEffect(() => {
    if (state === "request_access" && pathname !== "/request-access") {
      window.history.replaceState(null, "", "/request-access");
    } else if (state === "open" && pathname === "/request-access" && me?.member) {
      window.history.replaceState(null, "", "/");
    }
  }, [state, pathname, me?.member]);

  return (
    <TeamAccessContext.Provider value={me}>
      <AccessGateView
        state={state}
        landing={<LandingWithAuth />}
        requestAccess={me ? <RequestAccessConnected me={me} /> : null}
      >
        {children}
      </AccessGateView>
    </TeamAccessContext.Provider>
  );
}
