import { unconfirmed } from "./receipt-journal";
import { EMPTY_DRAFT, newRequestKey, type RequestDraft, type RequestPrefill } from "./order-model";

/* One open "New purchase request" form, and the sends still waiting for an
   answer. Convex keeps a mutation queued while the connection is down and
   delivers it once when it comes back, but the form that sent it can close
   first (leaving Orders closes it). Without a memory of that send, a
   fresh form would get a fresh key and a resend would file the request
   twice. So each send is remembered here, in memory only and per person,
   until it settles, and New request reopens it instead of starting over.

   The form only lives in memory. After a reload an opaque key can find
   the receipt, never the draft or the ship-to address. No React and no Convex
   imports, so bun tests run it directly. */

export type RequestSession = {
  draft: RequestDraft;
  droppedUrl: boolean;
  /** One per form session, so a retry can't file the request twice. */
  requestKey: string;
  /** Set when this form reopened a send that is still waiting. */
  pending?: Promise<void>;
  interruptedKey?: string;
  retrying?: boolean;
  handoff?: boolean;
  /** What Start another opens instead: a blank form, or the handoff that
   *  arrived while the send was waiting, with its own new key. */
  another?: RequestSession;
};

type PendingRequest = {
  requestKey: string;
  draft: RequestDraft;
  /** Settles with the send. Rejection means the server filed nothing. */
  settled: Promise<void>;
};

/* Keyed by form owner (workspace and person, see form-owner.ts). Entries
   leave when their send settles or when their owner signs out. */
const pendingByOwner = new Map<string, PendingRequest[]>();

export function newSession(prefill?: RequestPrefill & { rejectedUrl: boolean }): RequestSession {
  return {
    handoff: !!prefill,
    draft: prefill
      ? {
          ...EMPTY_DRAFT,
          url: prefill.url,
          title: prefill.title,
          quantity: prefill.quantity || EMPTY_DRAFT.quantity,
        }
      : EMPTY_DRAFT,
    droppedUrl: prefill?.rejectedUrl ?? false,
    requestKey: newRequestKey(),
  };
}

/** A fresh form for New request or a chat handoff, unless this person
 *  still has a send waiting: then that send, same key and same details, so
 *  a resend gets the request the server already has instead of a second
 *  one. The fresh form waits behind Start another. */
export function openRequest(owner: string | null, prefill?: RequestPrefill & { rejectedUrl: boolean }): RequestSession {
  return pickUp(newSession(prefill), owner);
}

/** Same check for a form opened before anyone was known (a handoff that
 *  lands while Orders loads), once its owner shows up. */
export function pickUp(session: RequestSession, owner: string | null): RequestSession {
  if (session.pending || owner === null) return session;
  const waiting = pendingByOwner.get(owner)?.at(-1);
  if (!waiting) {
    const interruptedKey = unconfirmed(owner).at(-1);
    return interruptedKey ? { ...session, interruptedKey } : session;
  }
  return {
    draft: waiting.draft,
    droppedUrl: false,
    requestKey: waiting.requestKey,
    pending: waiting.settled,
    another: session,
  };
}

/** The product link has already left the URL. Keep it separate from the
 *  interrupted send, with its own key and no details from that send. */
export function linkedReview(session: RequestSession): RequestSession | null {
  return session.handoff ? { ...session, interruptedKey: undefined } : null;
}

export function retryInterrupted(session: RequestSession): RequestSession {
  if (!session.interruptedKey) return session;
  return {
    ...newSession(),
    requestKey: session.interruptedKey,
    retrying: true,
    another: linkedReview(session) ?? undefined,
  };
}

/** Once a restored send fails the form is editable again. An old rejection
 *  must not unlock a more recent attempt, even one with the same key. */
export function failedSend(current: RequestSession | null, pending: Promise<void>): RequestSession | null {
  return current?.pending === pending ? { ...current, pending: undefined } : current;
}

/** Cancelling a retry discards only its edits. If a separate product was
 *  waiting, go back to the receipt check without deciding it for the user. */
export function dismissRequest(current: RequestSession | null, requestKey: string): RequestSession | null {
  if (!current || current.requestKey !== requestKey) return current;
  if (!current.retrying || current.pending || !current.another?.handoff) return null;
  return { ...current.another, interruptedKey: current.requestKey };
}

/** Remembers a send until it settles. */
export function trackSend(owner: string, requestKey: string, draft: RequestDraft, send: Promise<unknown>): void {
  const entry: PendingRequest = { requestKey, draft, settled: send.then(() => undefined) };
  // Whoever reopens the form reports the failure; nobody waiting is fine.
  entry.settled.catch(() => undefined);
  pendingByOwner.set(owner, [...(pendingByOwner.get(owner) ?? []), entry]);
  const evict = () => {
    const rest = (pendingByOwner.get(owner) ?? []).filter((item) => item !== entry);
    if (rest.length > 0) pendingByOwner.set(owner, rest);
    else pendingByOwner.delete(owner);
  };
  send.then(evict, evict);
}

/** This owner's send of exactly this key, reopened, if it still waits. */
export function resumeSend(owner: string, requestKey: string): RequestSession | null {
  const waiting = pendingByOwner.get(owner)?.find((item) => item.requestKey === requestKey);
  return waiting
    ? { draft: waiting.draft, droppedUrl: false, requestKey, pending: waiting.settled }
    : null;
}

/** Drops everything remembered for an owner who is no longer signed in. */
export function forgetSends(owner: string): void {
  pendingByOwner.delete(owner);
}

export function afterConfirmation(current: RequestSession | null, requestKey: string) {
  if (current?.requestKey !== requestKey) return current;
  // The product link has already been consumed. Keep its unsent review.
  return current.another?.handoff ? current.another : null;
}
