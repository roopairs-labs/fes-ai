/* Closing a search, comparison or chat unmounts its review. Hold only the
   pending operation and a short-lived receipt, not the draft or address. */
type Entry = { promise: Promise<string>; id?: string };
const entries = new Map<string, Entry>();
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((listener) => listener());

export function reviewScope(member: { workspaceId: string; userId: string }, path: string | null, product: string, messageId: string) {
  return JSON.stringify([member.workspaceId, member.userId, path, messageId, product]);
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

export function sendOnce(scope: string, send: () => Promise<string>) {
  const existing = entries.get(scope);
  if (existing) return existing.promise;
  const promise = Promise.resolve().then(send);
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
