"use client";

import { createContext, useContext } from "react";

import type { AccessMe } from "./team-access";

/* The shell reads `membership/access:me` once and shares it here, so deep
   components (the Request service button on a result card) can ask "is this
   person on a team?" without opening their own subscription. Outside the
   shell (tests, shared pages) there is no provider and nobody is a member,
   so team-only controls simply don't render. */
export const TeamAccessContext = createContext<AccessMe | undefined>(undefined);

export function useTeamAccess(): AccessMe | undefined {
  return useContext(TeamAccessContext);
}

export function useTeamMember(): AccessMe["member"] {
  return useContext(TeamAccessContext)?.member ?? null;
}

/** How far a sign-out is: nobody asked, Clerk is asked, or it didn't work. */
export type Leaving = "no" | "asking" | "refused";

/* Clerk takes the person off the page before its server has said yes to a
   sign-out, and the button they pressed goes with them. So the asking is done
   above every page (components/one-person-per-page.tsx), which is still there
   for the answer. */
export const SignOutContext = createContext<{
  leaving: Leaving;
  /** Signs out and opens this address as a new page. */
  signOut: (address: string) => void;
  /** Back into the app after a sign-out that didn't work. */
  stay: () => void;
}>({
  leaving: "no",
  signOut() {
    throw new Error("Signing out needs OnePersonPerPage above it.");
  },
  stay() {},
});

/** Signs out, for a button under the access gate, which says so when that
 *  didn't work. */
export function useSignOut(): () => void {
  const { signOut } = useContext(SignOutContext);
  return () => signOut("/");
}
