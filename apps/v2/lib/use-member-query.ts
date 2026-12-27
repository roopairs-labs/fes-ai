"use client";

import { useConvexAuth } from "convex/react";
import type { FunctionArgs, FunctionReference, FunctionReturnType } from "convex/server";

import { accessGate } from "./team-access";
import { teamApi } from "./team-api";
import { useTeamAccess } from "./team-context";
import { useOptionalQuery, useQueryResult } from "./use-optional-query";

/** Whether the server will answer this person's member-only requests. Being
 *  signed in is not enough while the site is invite only: someone waiting for
 *  access is refused too. Inside the shell the access gate has already asked;
 *  a public page asks here. */
export function useHasSeat(): boolean {
  const { isAuthenticated } = useConvexAuth();
  const shared = useTeamAccess();
  const own = useOptionalQuery(teamApi.me, shared ? "skip" : {}, "access check");
  return isAuthenticated && accessGate(shared ?? own) === "open";
}

/** Member-only data the page can live without (the live model list, starred
 *  models, a saved toggle). It is asked only for someone with a seat, and a
 *  failed read counts as not loaded instead of taking the page down. */
export function useMemberQuery<Query extends FunctionReference<"query">>(
  query: Query,
  args: FunctionArgs<Query>,
  region: string,
): FunctionReturnType<Query> | undefined {
  return useMemberQueryResult(query, args, region).data;
}

/** The same read, telling a failure apart from one still loading. For a saved
 *  choice, that is the difference between waiting and not writing over a
 *  value nobody has seen. */
export function useMemberQueryResult<Query extends FunctionReference<"query">>(
  query: Query,
  args: FunctionArgs<Query>,
  region: string,
): { data: FunctionReturnType<Query> | undefined; failed: boolean } {
  const hasSeat = useHasSeat();
  return useQueryResult(query, hasSeat ? args : "skip", region);
}
