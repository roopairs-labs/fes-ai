import type { WorkspaceModules } from "@/lib/workspace-modules";
import type { RequestDraft } from "./order-model";
import { afterConfirmation, unfiledRequest, type RequestSession } from "./request-session";

/* The open request form (or its recovery check) when the Orders panel falls
   over. A failed overview read throws into the Orders error screen, which
   unmounts the panel and the half-typed draft with it. The panel hands its
   open form to a keeper owned by OrdersView, above the error screen, and
   takes it back only once a fresh overview names the same person in the
   same workspace.

   One keeper per mounted OrdersView, one form at most, memory only. It dies
   with OrdersView (another face, a sign-out that unmounts the shell) and is
   emptied when Orders is left, its grant is denied or can't be checked, or
   the signed-in account changes. No React or Convex imports, so bun tests
   run it directly. */

type KeptForm = { owner: string; session: RequestSession; draft: RequestDraft };

export type FormKeeper = {
  kept: KeptForm | null;
  /** The account and workspace whose grant OrdersView last saw. */
  scope: string | null;
};

export function createKeeper(): FormKeeper {
  return { kept: null, scope: null };
}

/** What OrdersView's route and grant say about kept forms: a scope to keep
 *  them under, null to drop them, or undefined while the grant loads. */
export function keeperScope(pathname: string | null, access: WorkspaceModules): string | null | undefined {
  if (pathname !== "/orders") return null;
  if (access.kind === "loading") return undefined;
  if (access.kind !== "ready" || !access.orders) return null;
  return `${access.workspaceId}:${access.userId}`;
}

/** Applies a scope: leaving, a lost or unchecked grant, or another account
 *  empties the keeper. */
export function settleKeeper(keeper: FormKeeper, scope: string | null | undefined): void {
  if (scope === undefined) return;
  if (scope === null || (keeper.scope !== null && keeper.scope !== scope)) keeper.kept = null;
  keeper.scope = scope;
}

/** Called as the panel unmounts, with the owner its last overview verified.
 *  If the unmount was a deliberate departure, OrdersView empties the keeper
 *  right after, in the same commit. */
export function keepOnUnmount(
  keeper: FormKeeper,
  owner: string | null,
  session: RequestSession | null,
  draft: RequestDraft | null,
): void {
  if (owner === null) return;
  keeper.kept = session ? { owner, session, draft: draft ?? session.draft } : null;
}

/** The kept form for a freshly verified owner, exactly as it was. A send of
 *  its own key still waiting comes back as that send, locked, so the form
 *  can't file it twice, and a refused one with the reason. Another send
 *  settling never touches it. Reads only: the panel empties the keeper once
 *  the restore has committed. */
export function keptForm(keeper: FormKeeper, owner: string): RequestSession | null {
  const kept = keeper.kept;
  if (!kept || kept.owner !== owner) return null;
  const { session, draft } = kept;
  const sent = session.pending ? undefined : unfiledRequest(owner, session.requestKey);
  if (sent?.pending || sent?.refused) return { ...session, ...sent, another: session.another };
  const edited = draft !== session.draft;
  return { ...session, draft, droppedUrl: session.droppedUrl && !edited };
}

/** Confirm only the sent form. A consumed product link waiting behind it
 *  still needs its own review, just as it would on the mounted panel. */
export function forgetForm(keeper: FormKeeper, owner: string, requestKey: string): void {
  const kept = keeper.kept;
  if (!kept || kept.owner !== owner || kept.session.requestKey !== requestKey) return;
  const next = afterConfirmation(kept.session, requestKey);
  keeper.kept = next ? { owner, session: next, draft: next.draft } : null;
}

export function clearKept(keeper: FormKeeper): void {
  keeper.kept = null;
}
