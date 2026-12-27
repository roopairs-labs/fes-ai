import type { ServiceRequestStatus } from "@whirl/backend/convex/serviceRequests/validators";

/* The status choice and note someone is writing on an open request, or the
   question whether to cancel it, pinned to the request version they started
   from. A live update to the row never
   moves that pin: a change made while they were writing has to be seen and
   acknowledged before anything is sent (requests.ts checks the same version
   again when the change lands). */

export type StatusDraft = {
  next: ServiceRequestStatus | "";
  note: string;
  /** Being asked whether to cancel the request. */
  cancelling?: boolean;
  basis: number | null;
};

export type StatusEdit = Partial<Omit<StatusDraft, "basis">>;

export const EMPTY_DRAFT: StatusDraft = { next: "", note: "", basis: null };

const writing = (draft: StatusDraft) => draft.next !== "" || draft.note !== "" || !!draft.cancelling;

/** The version a send would be checked against. */
export function draftBasis(draft: StatusDraft, revision: number): number {
  return writing(draft) ? (draft.basis ?? revision) : revision;
}

/** Starting a draft pins the version on screen; editing one keeps its pin. */
export function editDraft(draft: StatusDraft, patch: StatusEdit, revision: number): StatusDraft {
  return { ...draft, ...patch, basis: draftBasis(draft, revision) };
}

export function isStale(draft: StatusDraft, revision: number): boolean {
  return draftBasis(draft, revision) !== revision;
}

/** Acknowledge a newer version: the choice was made against the old one, so
 *  it is cleared; the note is kept and now applies to `revision`. */
export function rebaseDraft(draft: StatusDraft, revision: number): StatusDraft {
  return { next: "", note: draft.note, basis: revision };
}

export type SendPlan = { kind: "send"; expectedRevision: number } | { kind: "changed"; draft: StatusDraft };

/** What clicking Update or Cancel request does with this draft. */
export function planSend(draft: StatusDraft, revision: number): SendPlan {
  if (isStale(draft, revision)) return { kind: "changed", draft: rebaseDraft(draft, revision) };
  return { kind: "send", expectedRevision: draftBasis(draft, revision) };
}

/** The server's version check refused the change (code STALE or RELOAD). */
export function conflictRevision(error: unknown): { code: "STALE" | "RELOAD"; revision?: number } | null {
  const data = (error as { data?: { code?: unknown; revision?: unknown } } | null)?.data;
  if (data?.code !== "STALE" && data?.code !== "RELOAD") return null;
  return { code: data.code, ...(typeof data.revision === "number" ? { revision: data.revision } : {}) };
}
