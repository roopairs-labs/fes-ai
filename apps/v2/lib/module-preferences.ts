/* Which team modules a member keeps in their navigation. Chat is always
   there; the modules in the server's list (workspaceModules/registry.ts) are
   what a person can add or leave out. Team, deep links and authorization
   never read this: a hidden module still opens from a link, and the server
   decides who may use it.

   A member who never chose keeps today's navigation. Only an explicit save
   changes it, and nothing here writes on its own.

   No React and no Convex runtime, so bun tests run it directly. */

import {
  ALL_MODULES,
  MODULE_KEYS,
  moduleLabels,
  MODULES,
  perModule,
  savedModules,
  SEATLESS_MODULES,
  type ModuleFlags,
  type ModuleKey,
} from "@whirl/backend/convex/workspaceModules/registry";
import type { AccessMe } from "./team-access";

export {
  ALL_MODULES,
  MODULE_KEYS,
  moduleLabels,
  MODULES,
  NO_MODULES,
  perModule,
  savedModules,
  SEATLESS_MODULES,
  type ModuleFlags,
  type ModuleKey,
} from "@whirl/backend/convex/workspaceModules/registry";

/** The saved choice, as `modulePreferences.get` returns it. */
export type ModulePrefs = ModuleFlags;

export type ModulePrefsState =
  /** Not a signed-in active member with a workspace: nothing to set up. */
  | { kind: "ineligible" }
  | { kind: "loading"; workspaceId: string }
  /** A member who never chose. Navigation stays as it always was. */
  | { kind: "unconfigured"; workspaceId: string }
  | { kind: "configured"; workspaceId: string; prefs: ModulePrefs };

/** The workspace whose preferences apply, or null when the caller may not
 *  have any (signed out, not a member, or a member with no workspace).
 *  The server distinguishes a platform admin without a seat from a seated owner. */
export function prefsWorkspace(access: AccessMe | undefined): string | null {
  if (!access?.signedIn) return null;
  return access.member?.workspaceId || null;
}

/** The module flags in something the server sent, or null if one of them is
 *  malformed. A server from before Agents had a switch doesn't send it, and
 *  that means on, as in a saved row. */
export function parseModuleFlags(raw: unknown): ModuleFlags | null {
  if (!raw || typeof raw !== "object") return null;
  const values = raw as Partial<Record<ModuleKey, unknown>>;
  const wellFormed = (module: ModuleKey) =>
    typeof values[module] === "boolean" || (values[module] === undefined && !MODULES[module].needsSeat);
  return MODULE_KEYS.every(wellFormed) ? savedModules(values as Partial<ModuleFlags>) : null;
}

/** Parse what the server sent. `undefined` is still loading (or a failed
 *  read), `null` is never chosen. Anything malformed reads as loading, so a
 *  bad answer can never hide a module. */
export function parseModulePrefs(raw: unknown): ModulePrefs | null | undefined {
  return raw === null ? null : (parseModuleFlags(raw) ?? undefined);
}

export function modulePrefsState(access: AccessMe | undefined, raw: unknown): ModulePrefsState {
  const workspaceId = prefsWorkspace(access);
  if (!workspaceId || raw === "no_seat") return { kind: "ineligible" };
  const prefs = parseModulePrefs(raw);
  if (prefs === undefined) return { kind: "loading", workspaceId };
  if (prefs === null) return { kind: "unconfigured", workspaceId };
  return { kind: "configured", workspaceId, prefs };
}

/** Team rows show for team members and the platform admin, as before. */
export function isOnTeam(access: AccessMe | undefined): boolean {
  return access?.member != null || access?.platformAdmin === true;
}

/** The modules navigation shows. Off the team: the ones that don't need a
 *  seat. On the team: everything until the member makes an explicit choice. */
export function visibleModules(onTeam: boolean, state: ModulePrefsState, allowed: ModulePrefs = ALL_MODULES): ModulePrefs {
  if (!onTeam) return SEATLESS_MODULES;
  const chosen = state.kind === "configured" ? state.prefs : ALL_MODULES;
  return perModule((module) => chosen[module] && allowed[module]);
}

/** The save button says exactly what it will do. Three names don't fit it on
 *  a small phone, so from there it counts them. */
export function saveLabel(choice: ModulePrefs): string {
  const chosen = MODULE_KEYS.filter((module) => choice[module]);
  if (chosen.length === 0) return "Keep it chat only";
  return `Show ${chosen.length > 2 ? `these ${chosen.length}` : moduleLabels(chosen)}`;
}

/** The toast after a save, in the same words. */
export function savedMessage(choice: ModulePrefs): string {
  return MODULE_KEYS.some((module) => choice[module])
    ? "Menu updated. Change it anytime in Settings."
    : "Chat only it is. Change it anytime in Settings.";
}

/** The chat face can hold the setup only on a fresh signed-in home chat:
 *  never over an open thread (new or existing) and never in incognito. */
export function chatFaceOffersSetup({
  inThread,
  incognito,
  signedIn,
}: {
  inThread: boolean;
  incognito: boolean;
  signedIn: boolean;
}): boolean {
  return signedIn && !inThread && !incognito;
}

/** Whether the inline setup belongs on the home chat right now. It only
 *  offers itself to a member who never chose and didn't wave it off, and it
 *  steps aside while there's something in the composer, unless the person
 *  already opened it. */
export function shouldOfferSetup({
  state,
  dismissed,
  draft,
  expanded,
}: {
  state: ModulePrefsState;
  dismissed: boolean;
  draft: string;
  expanded: boolean;
}): boolean {
  if (state.kind !== "unconfigured" || dismissed) return false;
  return expanded || draft.trim() === "";
}
