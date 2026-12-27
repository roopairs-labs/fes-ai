"use client";

import { useAuth } from "@clerk/nextjs";
import type { FunctionArgs } from "convex/server";
import { useMutation } from "convex/react";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";
import { api } from "@whirl/backend/convex/_generated/api";

import {
  isOnTeam,
  modulePrefsState,
  prefsWorkspace,
  SEATLESS_MODULES,
  visibleModules,
  type ModulePrefs,
  type ModulePrefsState,
} from "./module-preferences";
import { teamErrorText } from "./team-access";
import { useTeamAccess } from "./team-context";
import { useWorkspaceModules } from "./workspace-modules";
import { useOptionalQuery } from "./use-optional-query";

/* The only place the UI talks to the module preference functions
   (packages/backend/convex/modulePreferences.ts): one read, one save.
   The read is optional on purpose: while it loads, fails, or the caller
   isn't an eligible member, the state says so and navigation keeps the
   modules it always had. */

export const SAVE_ERROR = "Couldn't save your menu. Check your connection and try again.";

export function useModulePrefsState(): ModulePrefsState {
  const access = useTeamAccess();
  const raw = useOptionalQuery(
    api.modulePreferences.get,
    prefsWorkspace(access) ? {} : "skip",
    "Module preferences",
  );
  return modulePrefsState(access, raw);
}

/** Saves an explicit choice. Rejects with a sentence the UI can show. */
export function useSaveModulePrefs() {
  const { userId } = useAuth();
  const save = useMutation(api.modulePreferences.change);
  const workspaceId = prefsWorkspace(useTeamAccess());
  return async (change: FunctionArgs<typeof api.modulePreferences.change>["change"]) => {
    if (!workspaceId || !userId) throw new Error(SAVE_ERROR);
    try {
      await save({
        expectedWorkspaceId: workspaceId as Id<"workspaces">,
        expectedUserId: userId,
        change,
      });
    } catch (error) {
      throw new Error(teamErrorText(error, SAVE_ERROR));
    }
  };
}

/** What the sidebar and the tab bar draw: each module per the member's
 *  choice, and on a phone the people in their workspace. */
export function useNavModules(): ModulePrefs & { members: boolean } {
  const access = useTeamAccess();
  const state = useModulePrefsState();
  const onTeam = isOnTeam(access);
  const accessRights = useWorkspaceModules();
  const allowed = accessRights.kind === "ready" ? accessRights : SEATLESS_MODULES;
  return { ...visibleModules(onTeam, state, allowed), members: access?.member != null };
}
