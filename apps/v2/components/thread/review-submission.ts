import { parseProductItem } from "@whirl/backend/convex/procurement/productUrl";

/* Closing a search, comparison or chat unmounts its review. Hold only the
   pending operation and a short-lived receipt, not the draft or address. */
type Entry = Origin & { promise: Promise<string>; id?: string };
/** The form a send came from, and the key it uses when it asks again. */
type Origin = { form?: string; againKey?: string };
const entries = new Map<string, Entry>();
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((listener) => listener());

export function reviewScope(member: { workspaceId: string; userId: string }, path: string | null, product: string, messageId: string) {
  const itemKey = parseProductItem(product)?.itemKey ?? product;
  return JSON.stringify([member.workspaceId, member.userId, path, messageId, itemKey]);
}

export function subscribeToReviews(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function submissionFor(scope: string) {
  return entries.get(scope);
}

export function dismissReceipt(scope: string) {
  if (entries.get(scope)?.id) {
    entries.delete(scope);
    notify();
  }
}

// The same saved turn and product must replay even after the tab closes.
// Keep edited form fields out of the key so the server rejects conflicting retries.
export async function requestKeyFor(scope: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(scope));
  return "chat_" + Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Each form sends once. Another form for the same product asks the server for
 *  its own answer: the same request for the same details, or a refusal. */
export function sendOnce(scope: string, send: (requestKey: string) => Promise<string>, origin: Origin = {}) {
  const existing = entries.get(scope);
  if (existing && existing.form === origin.form) return existing.promise;
  const promise = (origin.againKey ? Promise.resolve(origin.againKey) : requestKeyFor(scope)).then(send);
  if (existing) return promise;
  entries.set(scope, { ...origin, promise });
  notify();
  void promise.then((id) => {
    entries.set(scope, { ...origin, promise, id });
    notify();
    setTimeout(() => {
      if (entries.get(scope)?.promise === promise) dismissReceipt(scope);
    }, 5 * 60_000);
  }, () => {
    entries.delete(scope);
    notify();
  });
  return promise;
}
