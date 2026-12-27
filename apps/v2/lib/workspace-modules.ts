"use client";

import { createContext, createElement, useContext, useMemo, type ReactNode } from "react";
import { useAuth } from "@clerk/nextjs";
import { useConvexAuth, useQueries, type RequestForQueries } from "convex/react";
import { api } from "@whirl/backend/convex/_generated/api";
import { parseModuleFlags, type ModuleFlags, type ModuleKey } from "./module-preferences";
import type { AccessMe, TeamRole } from "./team-access";
import { useTeamAccess } from "./team-context";

export type WorkspaceModules =
  | ({ kind: "ready"; userId: string; workspaceId: string; role: TeamRole } & ModuleFlags)
  | { kind: "loading" | "unavailable" | "ineligible" };

// Outside the signed-in shell, cards may render without Clerk or Convex.
export const WorkspaceModulesContext = createContext<WorkspaceModules>({ kind: "ineligible" });

export function useWorkspaceModules(): WorkspaceModules {
  return useContext(WorkspaceModulesContext);
}

/** Whether a workspace admin turned this module off for them. False until
 *  that's known, and for anyone without a seat. */
export function useTurnedOff(module: ModuleKey): boolean {
  const access = useWorkspaceModules();
  return access.kind === "ready" && !access[module];
}

/** Only a workspace id starts the subscription. Null is a known nonmember;
 * undefined means Clerk, Convex, or the team gate has not answered yet. */
export function moduleQueryWorkspace(
  userId: string | null | undefined,
  authenticated: boolean | undefined,
  access: AccessMe | undefined,
): string | null | undefined {
  if (userId === null || authenticated === false) return null;
  if (access && (!access.signedIn || !access.member?.workspaceId)) return null;
  if (!userId || authenticated === undefined || !access) return undefined;
  return access.member?.workspaceId || null;
}

// useQueries returns query failures as values. An unavailable grant must
// hide the controls, not throw an error into an otherwise usable chat.
export function workspaceModuleState(userId: string, workspaceId: string, mine: unknown): WorkspaceModules {
  if (mine === undefined) return { kind: "loading" };
  if (mine === null) return { kind: "ineligible" };
  if (typeof mine !== "object" || mine instanceof Error) return { kind: "unavailable" };
  const { userId: subject, workspaceId: workspace, role } = mine as Record<string, unknown>;
  if (role !== "owner" && role !== "admin" && role !== "member") return { kind: "unavailable" };
  const rights = parseModuleFlags(mine);
  if (subject !== userId || workspace !== workspaceId || !rights) return { kind: "unavailable" };
  return { kind: "ready", userId, workspaceId, role, ...rights };
}

export function WorkspaceModulesProvider({ children }: { children: ReactNode }) {
  const clerk = useAuth();
  const auth = useConvexAuth();
  const access = useTeamAccess();
  const userId = !clerk.isLoaded ? undefined : clerk.isSignedIn ? clerk.userId : null;
  const workspaceId = moduleQueryWorkspace(userId, auth.isLoading ? undefined : auth.isAuthenticated, access);
  const eligible = Boolean(workspaceId);
  const queries = useMemo((): RequestForQueries => {
    if (!eligible) return {};
    return { mine: { query: api.workspaceModules.mine, args: {} } };
  }, [eligible]);
  const { mine } = useQueries(queries);
  const value = useMemo<WorkspaceModules>(() => {
    if (workspaceId === undefined) return { kind: "loading" };
    if (!workspaceId || !userId) return { kind: "ineligible" };
    return workspaceModuleState(userId, workspaceId, mine);
  }, [userId, workspaceId, mine]);
  return createElement(WorkspaceModulesContext.Provider, { value }, children);
}
