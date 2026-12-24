import type { FunctionReturnType } from "convex/server";
import type { api } from "@whirl/backend/convex/_generated/api";

import { MODULE_COPY, MODULE_KEYS, type ModuleKey, type ModulePrefs } from "@/lib/module-preferences";
import { isTeamAdmin, type TeamMemberRow, type TeamRole } from "@/lib/team-access";

/* Per-member Access, client side: who gets the Access button, what the
   dialog shows for a `workspaceModules.member` answer, and the bookkeeping
   for each module's save. Access is permission (what someone may use);
   the sidebar choice is personal visibility; the role sits above both.
   The server enforces all of it. This only decides what to draw.

   No React and no Convex runtime imports, so bun tests run it directly. */

export type MemberAccessAnswer = FunctionReturnType<typeof api.workspaceModules.member>;
export type MemberAccessSaved = FunctionReturnType<typeof api.workspaceModules.setMember>;

/** Everything one open dialog is about. Any answer that names a different
 *  workspace, actor, membership or person is about someone else. */
export type AccessTarget = {
  workspaceId: string;
  actorUserId: string;
  membershipId: string;
  userId: string;
};

/** One string per dialog subject; a change in any part is a new dialog. */
export function accessKey(target: AccessTarget): string {
  return `${target.workspaceId}:${target.actorUserId}:${target.membershipId}:${target.userId}`;
}

export type MemberAccessView =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  /** No longer an active member of this workspace. */
  | { kind: "gone" }
  /** The answer is about a different workspace, actor or person. */
  | { kind: "changed" }
  /** Admins and owners can use every module; nothing to set. */
  | { kind: "fixed"; role: TeamRole }
  | { kind: "ready"; access: ModulePrefs };

type Actor = { userId: string; role: TeamRole };

/** The Access button shows only to an owner or admin with a verified seat,
 *  on someone else, who is an ordinary member. `actor.userId` is the row the
 *  server flagged as the caller (empty when it isn't loaded or there is no
 *  seat, as for a platform admin who only looks like an owner), so an
 *  unverified actor gets no button. The roster page is never searched: it
 *  may not hold the caller's row. */
export function canEditMemberAccess({
  actor,
  row,
  workspaceId,
}: {
  actor: Actor;
  row: TeamMemberRow;
  workspaceId: string | null | undefined;
}): boolean {
  if (!workspaceId || !actor.userId || !isTeamAdmin(actor.role)) return false;
  return row.userId !== actor.userId && row.role === "member";
}

export function memberDisplayName(row: Pick<TeamMemberRow, "name" | "email">): string {
  return row.name || row.email.split("@")[0];
}

export const LOAD_ERROR = "Couldn't load access. Check your connection and try again.";
export const SAVE_ERROR = "Couldn't save that. Check your connection and try again.";
export const CHANGED_TEXT = "This changed while the window was open. Close it and open it again.";

/** What the dialog draws. Never a switch that might lie: anything not a
 *  fresh answer about exactly this person reads as not ready. */
export function memberAccessView(
  answer: MemberAccessAnswer | Error | undefined,
  target: AccessTarget,
  errorText: (error: Error) => string = () => LOAD_ERROR,
): MemberAccessView {
  if (answer instanceof Error) return { kind: "error", message: errorText(answer) };
  if (answer === undefined) return { kind: "loading" };
  if (answer === null) return { kind: "gone" };
  const { member } = answer;
  if (
    answer.workspaceId !== target.workspaceId ||
    answer.userId !== target.actorUserId ||
    member.membershipId !== target.membershipId ||
    member.userId !== target.userId
  ) {
    return { kind: "changed" };
  }
  if (!member.configurable) return { kind: "fixed", role: member.role };
  return { kind: "ready", access: { orders: member.orders, requests: member.requests } };
}

/** A failed save that comes back after the dialog closed still gets said,
 *  naming the person and the module so it can't be mistaken for another. */
export function closedFailureText(name: string, module: ModuleKey, message: string): string {
  return `${name}'s ${MODULE_COPY[module].label} access didn't change. ${message}`;
}

/** A save landed for this person in this workspace, not somewhere else. */
export function saveMatches(saved: MemberAccessSaved, target: AccessTarget): boolean {
  return saved.workspaceId === target.workspaceId && saved.userId === target.userId;
}

export type ModuleSave = { status: "saving"; enabled: boolean } | { status: "failed"; message: string };
export type ModuleSaves = Partial<Record<ModuleKey, ModuleSave>>;

export function isSaving(saves: ModuleSaves, module: ModuleKey): boolean {
  return saves[module]?.status === "saving";
}

/** Starts one module's save; the other module is untouched. */
export function beginSave(saves: ModuleSaves, module: ModuleKey, enabled: boolean): ModuleSaves {
  return { ...saves, [module]: { status: "saving", enabled } };
}

/** Ends one module's save: cleared on success, the reason kept on failure. */
export function endSave(saves: ModuleSaves, module: ModuleKey, failure?: string): ModuleSaves {
  const next = { ...saves };
  if (failure) next[module] = { status: "failed", message: failure };
  else delete next[module];
  return next;
}

/** The switches: a save on its way shows its target until the query has it. */
export function shownAccess(saved: ModulePrefs, saves: ModuleSaves): ModulePrefs {
  const shown = { ...saved };
  for (const key of MODULE_KEYS) {
    const save = saves[key];
    if (save?.status === "saving") shown[key] = save.enabled;
  }
  return shown;
}
