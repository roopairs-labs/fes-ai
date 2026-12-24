import type { RequestDraft } from "./order-model";
import { pickUp, resumeSend, type RequestSession } from "./request-session";

/* The open request form (or its recovery check) when Orders falls over.
   A failed overview read throws into the Orders error screen, which
   unmounts the panel and the half-typed draft with it. The panel hands
   its open form here as it unmounts, and takes it back only once a fresh
   overview names the same person in the same workspace.

   Memory only, per owner, and at most one form each. Nothing here goes to
   browser storage, so a reload forgets it. No React and no Convex imports,
   so bun tests run it directly. */

type KeptForm = { session: RequestSession; draft: RequestDraft };

const keptByOwner = new Map<string, KeptForm>();

/** Called as the panel unmounts. Leaving Orders on purpose closes the form,
 *  as it always has; anything else (an error, a lost grant check) keeps it.
 *  Returns whether it was kept. */
export function keepOnUnmount(
  owner: string | null,
  session: RequestSession | null,
  draft: RequestDraft | null,
  stillOnOrders: boolean,
): boolean {
  if (owner === null) return false;
  if (!stillOnOrders || session === null) {
    keptByOwner.delete(owner);
    return false;
  }
  keptByOwner.set(owner, { session, draft: draft ?? session.draft });
  return true;
}

/** The kept form for a freshly verified owner. A send of the same key still
 *  waiting wins, so the restored form can't file it a second time. Reads
 *  only: the panel clears the memory once the restore has committed. */
export function keptForm(owner: string): RequestSession | null {
  const kept = keptByOwner.get(owner);
  if (!kept) return null;
  const { session, draft } = kept;
  const waiting = session.pending ? null : resumeSend(owner, session.requestKey);
  if (waiting) return waiting;
  const edited = draft !== session.draft;
  return pickUp({ ...session, draft, droppedUrl: session.droppedUrl && !edited }, owner);
}

/** A send of this form landed: there is nothing left to restore. */
export function forgetForm(owner: string, requestKey: string): void {
  if (keptByOwner.get(owner)?.session.requestKey === requestKey) keptByOwner.delete(owner);
}

/** Someone verified and the restore (if any) is on screen, someone signed
 *  out, or the grant is confirmed gone: nothing kept may outlive that. */
export function clearKeptForms(): void {
  keptByOwner.clear();
}
