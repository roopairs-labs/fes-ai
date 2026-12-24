/* Which team modules a member keeps in their navigation. Chat is always
   there; Orders and Requests are the two modules a person can add or leave
   out. Team, deep links and authorization never read this: a hidden module
   still opens from a link, and the server decides who may use it.

   A member who never chose keeps today's navigation. Only an explicit save
   changes it, and nothing here writes on its own.

   No React and no Convex imports, so bun tests run it directly. */

import type { AccessMe } from "./team-access";

export type ModuleKey = "orders" | "requests";

/** The saved choice, as `modulePreferences.get` returns it. */
export type ModulePrefs = Record<ModuleKey, boolean>;

export const MODULE_KEYS: readonly ModuleKey[] = ["orders", "requests"];

export const ALL_MODULES: ModulePrefs = { orders: true, requests: true };
export const NO_MODULES: ModulePrefs = { orders: false, requests: false };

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

/** Parse what the server sent. `undefined` is still loading (or a failed
 *  read), `null` is never chosen. Anything malformed reads as loading, so a
 *  bad answer can never hide a module. */
export function parseModulePrefs(raw: unknown): ModulePrefs | null | undefined {
  if (raw === null) return null;
  if (!raw || typeof raw !== "object") return undefined;
  const { orders, requests } = raw as Record<string, unknown>;
  if (typeof orders !== "boolean" || typeof requests !== "boolean") return undefined;
  return { orders, requests };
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

/** The modules navigation shows. Off the team: none, as before. On the
 *  team: everything until the member makes an explicit choice. */
export function visibleModules(onTeam: boolean, state: ModulePrefsState, allowed: ModulePrefs = ALL_MODULES): ModulePrefs {
  if (!onTeam) return NO_MODULES;
  const chosen = state.kind === "configured" ? state.prefs : ALL_MODULES;
  return { orders: chosen.orders && allowed.orders, requests: chosen.requests && allowed.requests };
}

export const MODULE_COPY: Record<ModuleKey, { label: string; description: string }> = {
  orders: {
    label: "Orders",
    description: "Request parts and supplies for approval. Nothing is bought automatically.",
  },
  requests: {
    label: "Requests",
    description: "Record service requests for your team. This does not contact the Service Company.",
  },
};

/** The save button says exactly what it will do. */
export function saveLabel(choice: ModulePrefs): string {
  if (choice.orders && choice.requests) return "Show Orders and Requests";
  if (choice.orders) return "Show Orders";
  if (choice.requests) return "Show Requests";
  return "Keep it chat only";
}

/** The toast after a save, in the same words. */
export function savedMessage(choice: ModulePrefs): string {
  if (!choice.orders && !choice.requests) return "Chat only it is. Change it anytime in Settings.";
  return "Sidebar updated. Change it anytime in Settings.";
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
