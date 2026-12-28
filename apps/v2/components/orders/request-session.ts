import { parseProductItem } from "@whirl/backend/convex/procurement/productUrl";

import { unconfirmed } from "./receipt-journal";
import { EMPTY_DRAFT, newRequestKey, type RequestDraft, type RequestPrefill } from "./order-model";

/* One open "New purchase request" form, and the requests someone started but
   hasn't filed: typed, still on their way, or refused. Convex keeps a mutation
   queued while the connection is down and delivers it once when it comes back,
   but its form can close first. Without a memory of that send, a fresh form
   would get a fresh key and a resend would file the request twice. So each
   request is remembered here, in memory only and per person, until it's filed
   or cancelled, and New purchase request opens the last one again.

   After a reload an opaque key can find the receipt, never the draft or the
   ship-to address. No React and no Convex imports, so bun tests run it
   directly. */

export type RequestSession = {
  draft: RequestDraft;
  droppedUrl: boolean;
  /** One per form session, so a retry can't file the request twice. */
  requestKey: string;
  /** Set when this form reopened a send that is still waiting. Settles with
   *  that send. Rejection means the server filed nothing. */
  pending?: Promise<void>;
  /** The server's reason, when it refused this request the last time. */
  refused?: unknown;
  interruptedKey?: string;
  retrying?: boolean;
  handoff?: boolean;
  /** How many the product link asked for, when it said. */
  linkedQuantity?: string;
  /** What Start another opens instead: a blank form, or the handoff that
   *  arrived while the send was waiting, with its own new key. */
  another?: RequestSession;
};

/* The last one touched at the end, for one form owner at a time (workspace and
   person, see form-owner.ts). A request leaves when it's filed or cancelled,
   when its owner signs out, or when someone else starts one: whoever signs out
   from a chat has no Orders page open to clear it. */
let unfiled: { owner: string; requests: RequestSession[] } | null = null;

const unfiledBy = (owner: string) => (unfiled?.owner === owner ? unfiled.requests : []);

function remember(owner: string, session: RequestSession) {
  const others = unfiledBy(owner).filter((item) => item.requestKey !== session.requestKey);
  unfiled = { owner, requests: [...others, session] };
}

function forget(owner: string, session: RequestSession) {
  if (unfiled?.owner !== owner) return;
  unfiled = { owner, requests: unfiled.requests.filter((item) => item !== session) };
}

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
    linkedQuantity: prefill?.quantity || undefined,
    droppedUrl: prefill?.rejectedUrl ?? false,
    requestKey: newRequestKey(),
  };
}

/** The product a request is for, however its link is written. */
const productOf = ({ draft }: RequestSession) => parseProductItem(draft.url)?.itemKey;

/** What was started on for this link's product, with the link's quantity unless
 *  it's the same link again: then a quantity typed since stands. */
function goOnWith(started: RequestSession, { linkedQuantity }: RequestSession): RequestSession {
  if (!linkedQuantity || linkedQuantity === started.linkedQuantity) return { ...started, handoff: true };
  return { ...started, handoff: true, linkedQuantity, draft: { ...started.draft, quantity: linkedQuantity } };
}

/** What New purchase request or a product link opens: a request that isn't
 *  filed yet, same key and same details, so a resend gets the one the server
 *  already has instead of a second one. New purchase request brings back a
 *  refused one first, since the message about it says to look there, and then
 *  the last one touched. A link brings back a send still waiting, its own
 *  product's before any other, and then what was started on for its product.
 *  What was asked for now waits behind Start another. */
export function openRequest(owner: string | null, prefill?: RequestPrefill & { rejectedUrl: boolean }): RequestSession {
  return pickUp(newSession(prefill), owner);
}

/** Same check for a form opened before anyone was known (a handoff that
 *  lands while Orders loads), once its owner shows up. */
export function pickUp(session: RequestSession, owner: string | null): RequestSession {
  if (session.pending || owner === null) return session;
  const requests = unfiledBy(owner);
  if (!session.handoff) {
    const last = requests.findLast((item) => item.refused) ?? requests.at(-1);
    return last ? { ...last, another: session } : checkInterrupted(session, owner);
  }
  const product = productOf(session);
  const own = product ? requests.filter((item) => productOf(item) === product) : [];
  const started = own.findLast((item) => !item.pending);
  const asked = started ? goOnWith(started, session) : session;
  const ownSend = own.findLast((item) => item.pending);
  // Once this product's own send lands, the link has nothing left to ask for.
  if (ownSend) return { ...ownSend, another: { ...asked, handoff: false } };
  const send = requests.findLast((item) => item.pending);
  if (send) return { ...send, another: asked };
  return started ? asked : checkInterrupted(session, owner);
}

function checkInterrupted(session: RequestSession, owner: string): RequestSession {
  const interruptedKey = unconfirmed(owner).at(-1);
  return interruptedKey ? { ...session, interruptedKey } : session;
}

/** The product link has already left the URL. Keep it separate from the
 *  interrupted send, with its own key and no details from that send. */
export function linkedReview(session: RequestSession): RequestSession | null {
  return session.handoff ? { ...session, interruptedKey: undefined } : null;
}

/** A retry closed halfway comes back with what was typed into it. */
export function retryInterrupted(session: RequestSession, owner?: string): RequestSession {
  if (!session.interruptedKey) return session;
  return {
    ...newSession(),
    ...(owner && unfiledRequest(owner, session.interruptedKey)),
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

/** Remembers what's typed, so that closing the form doesn't lose it. Not what
 *  waits behind it: that can be filed on its own before this one comes back. */
export function keepTyped(owner: string, session: RequestSession, draft: RequestDraft): void {
  if (unfiledRequest(owner, session.requestKey)?.pending) return;
  remember(owner, { ...session, draft, droppedUrl: false, refused: undefined, another: undefined });
}

/** Cancel. A send on its way can't be called back, so that one stays. */
export function dropTyped(owner: string, requestKey: string): void {
  const typed = unfiledRequest(owner, requestKey);
  if (typed && !typed.pending) forget(owner, typed);
}

let onScreen: string | null = null;

/** Marks this request's form as on screen until the returned function runs. */
export function showingForm(requestKey: string): () => void {
  onScreen = requestKey;
  return () => {
    if (onScreen === requestKey) onScreen = null;
  };
}

/** Remembers a send until the server has filed it. A refused one stays, with
 *  the reason, ready to be sent again. The form shows how it went. `away` is
 *  told instead when that form isn't on screen anymore, also after Orders was
 *  left, which takes its whole page down. */
export function trackSend(
  owner: string,
  requestKey: string,
  draft: RequestDraft,
  send: Promise<unknown>,
  away: (outcome: "sent" | "refused") => void = () => {},
): void {
  const pending = send.then(() => undefined);
  // Whoever reopens the form reports the failure; nobody waiting is fine.
  pending.catch(() => undefined);
  const sent: RequestSession = {
    ...unfiledRequest(owner, requestKey),
    requestKey,
    draft,
    droppedUrl: false,
    refused: undefined,
    pending,
  };
  remember(owner, sent);
  const end = (outcome: "sent" | "refused", settle: () => void) => {
    // Sent again since, or its owner signed out.
    if (!unfiledBy(owner).includes(sent)) return;
    settle();
    if (onScreen !== requestKey) away(outcome);
  };
  send.then(
    () => end("sent", () => forget(owner, sent)),
    (refused: unknown) => end("refused", () => remember(owner, { ...sent, pending: undefined, refused })),
  );
}

/** This owner's request with exactly this key, if it isn't filed yet. */
export function unfiledRequest(owner: string, requestKey: string): RequestSession | undefined {
  return unfiledBy(owner).find((item) => item.requestKey === requestKey);
}

/** Drops everything remembered for an owner who is no longer signed in. */
export function forgetSends(owner: string): void {
  if (unfiled?.owner === owner) unfiled = null;
}

export function afterConfirmation(current: RequestSession | null, requestKey: string) {
  if (current?.requestKey !== requestKey) return current;
  // The product link has already been consumed. Keep its unsent review.
  return current.another?.handoff ? current.another : null;
}
