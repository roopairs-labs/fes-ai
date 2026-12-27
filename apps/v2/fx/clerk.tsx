"use client";

/* Stand-in for @clerk/nextjs. Unloaded during SSR and the first client
   render (like the real one), then signed in or out as the scenario says. */
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

import { readScenario } from "./scenario";

const AVATAR =
  "data:image/svg+xml;utf8," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><rect width="80" height="80" fill="#1A8656"/><text x="40" y="52" font-size="34" text-anchor="middle" fill="#fff" font-family="sans-serif">D</text></svg>',
  );

export const FX_USER = {
  id: "user_fx_dana",
  fullName: "Dana Whitfield-Okonkwo",
  firstName: "Dana",
  lastName: "Whitfield-Okonkwo",
  username: "dana",
  imageUrl: AVATAR,
  hasImage: false,
  primaryEmailAddressId: "idn_fx_1",
  primaryEmailAddress: {
    id: "idn_fx_1",
    emailAddress: "dana.whitfield-okonkwo@northfork-restaurant-group.example",
  },
  emailAddresses: [
    { id: "idn_fx_1", emailAddress: "dana.whitfield-okonkwo@northfork-restaurant-group.example" },
  ],
  createdAt: new Date("2026-11-02T10:00:00Z"),
  passwordEnabled: true,
  twoFactorEnabled: false,
  update: async () => FX_USER,
  setProfileImage: async () => ({}),
  reload: async () => FX_USER,
};

type State = { isLoaded: boolean; isSignedIn: boolean };

const ClerkContext = createContext<State>({ isLoaded: false, isSignedIn: false });

export function ClerkProvider({ children }: { children: ReactNode; [key: string]: unknown }) {
  const [state, setState] = useState<State>({ isLoaded: false, isSignedIn: false });
  useEffect(() => {
    setState({ isLoaded: true, isSignedIn: readScenario().auth === "in" });
  }, []);
  return <ClerkContext.Provider value={state}>{children}</ClerkContext.Provider>;
}

const getToken = async () => "fx-token";
const getNoToken = async () => null;
const noop = async () => undefined;

export function useAuth() {
  const { isLoaded, isSignedIn } = useContext(ClerkContext);
  return useMemo(
    () => ({
      isLoaded,
      isSignedIn: isLoaded ? isSignedIn : undefined,
      userId: !isLoaded ? undefined : isSignedIn ? FX_USER.id : null,
      sessionId: isLoaded && isSignedIn ? "sess_fx_1" : null,
      sessionClaims: isLoaded && isSignedIn ? { aud: "convex" } : null,
      orgId: null,
      orgRole: null,
      getToken: isLoaded && isSignedIn ? getToken : getNoToken,
      signOut: noop,
    }),
    [isLoaded, isSignedIn],
  );
}

export function useUser() {
  const { isLoaded, isSignedIn } = useContext(ClerkContext);
  return useMemo(
    () => ({
      isLoaded,
      isSignedIn: isLoaded ? isSignedIn : undefined,
      user: isLoaded && isSignedIn ? FX_USER : isLoaded ? null : undefined,
    }),
    [isLoaded, isSignedIn],
  );
}

const CLERK = {
  loaded: true,
  signOut: noop,
  openUserProfile: () => undefined,
  openSignIn: () => undefined,
  openSignUp: () => undefined,
  redirectToSignIn: noop,
  setActive: noop,
  /* auth-strategies.ts reads this to decide on the Google button. */
  __internal_environment: {
    userSettings: { social: { oauth_google: { enabled: true, authenticatable: true } } },
  },
};

export function useClerk() {
  return CLERK;
}

/* Every method a sign-in or sign-up panel may call resolves quietly; the
   panels only need to render and take input. */
function flowDouble() {
  const answer = { error: null, status: "needs_first_factor" };
  const handler: ProxyHandler<Record<string, unknown>> = {
    get(target, key) {
      if (key === "status") return null;
      if (key === "supportedSecondFactors") return [];
      if (key === "then") return undefined;
      if (typeof key === "symbol") return undefined;
      if (!(key in target)) {
        const fn = Object.assign(async () => answer, {});
        target[key] = new Proxy(fn as unknown as Record<string, unknown>, {
          get(fnTarget, inner) {
            if (inner === "then") return undefined;
            if (typeof inner === "symbol") return (fnTarget as never)[inner];
            if (inner in fnTarget) return (fnTarget as never)[inner];
            return async () => answer;
          },
        });
      }
      return target[key];
    },
  };
  return new Proxy({}, handler);
}

const SIGN_IN = flowDouble();
const SIGN_UP = flowDouble();
const SIGN_IN_RESULT = { isLoaded: true, signIn: SIGN_IN, setActive: noop, errors: {}, fetchStatus: "idle" };
const SIGN_UP_RESULT = { isLoaded: true, signUp: SIGN_UP, setActive: noop, errors: {}, fetchStatus: "idle" };

export function useSignIn() {
  return SIGN_IN_RESULT;
}

export function useSignUp() {
  return SIGN_UP_RESULT;
}

export function AuthenticateWithRedirectCallback() {
  return null;
}

export function SignedIn({ children }: { children: ReactNode }) {
  const { isLoaded, isSignedIn } = useContext(ClerkContext);
  return isLoaded && isSignedIn ? <>{children}</> : null;
}

export function SignedOut({ children }: { children: ReactNode }) {
  const { isLoaded, isSignedIn } = useContext(ClerkContext);
  return isLoaded && !isSignedIn ? <>{children}</> : null;
}
