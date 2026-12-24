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
