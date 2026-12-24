"use client";

import { useMutation } from "convex/react";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";
import { api } from "@whirl/backend/convex/_generated/api";

import {
  isOnTeam,
  modulePrefsState,
  prefsWorkspace,
  visibleModules,
  type ModulePrefs,
  type ModulePrefsState,
} from "./module-preferences";
import { teamErrorText } from "./team-access";
import { useTeamAccess } from "./team-context";
import { useOptionalQuery } from "./use-optional-query";

/* The only place the UI talks to the module preference functions
   (packages/backend/convex/modulePreferences.ts): one read, one save.
   The read is optional on purpose: while it loads, fails, or the caller
   isn't an eligible member, the state says so and navigation keeps the
   modules it always had. */

export const SAVE_ERROR = "Couldn't save your sidebar. Check your connection and try again.";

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
export function useSaveModulePrefs(): (prefs: ModulePrefs) => Promise<void> {
  const save = useMutation(api.modulePreferences.save);
  const workspaceId = prefsWorkspace(useTeamAccess());
  return async (prefs) => {
    if (!workspaceId) throw new Error(SAVE_ERROR);
    try {
      await save({
        expectedWorkspaceId: workspaceId as Id<"workspaces">,
        orders: prefs.orders,
        requests: prefs.requests,
      });
    } catch (error) {
      throw new Error(teamErrorText(error, SAVE_ERROR));
    }
  };
}

/** What the sidebar and the tab bar draw: Orders and Requests per the
 *  member's choice, and Team exactly as before. */
export function useNavModules(): ModulePrefs & { team: boolean } {
  const access = useTeamAccess();
  const state = useModulePrefsState();
  const onTeam = isOnTeam(access);
  return { ...visibleModules(onTeam, state), team: onTeam };
}
