import { parseProductItem } from "@whirl/backend/convex/procurement/productUrl";

/* Closing a search, comparison or chat unmounts its review. Hold only the
   pending operation and a short-lived receipt, not the draft or address. */
type Entry = { promise: Promise<string>; id?: string };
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

export function sendOnce(scope: string, send: (requestKey: string) => Promise<string>) {
  const existing = entries.get(scope);
  if (existing) return existing.promise;
  const promise = requestKeyFor(scope).then(send);
  entries.set(scope, { promise });
  notify();
  void promise.then((id) => {
    entries.set(scope, { promise, id });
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
