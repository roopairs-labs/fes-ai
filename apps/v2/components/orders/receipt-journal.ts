/* The only durable part of an interrupted manual request is its random key.
   sessionStorage survives a reload of the tab. It may be unavailable, so
   the same-session pending send must work independently of this journal. */
const valid = /^po_[A-Za-z0-9_-]{5,69}$/;
const keyFor = (owner: string) => `fes:unconfirmed-orders:${owner}`;

function tabStorage(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

export function unconfirmed(owner: string, store = tabStorage()): string[] {
  try {
    const keys: unknown = JSON.parse(store?.getItem(keyFor(owner)) ?? "[]");
    if (!Array.isArray(keys)) return [];
    return keys.filter((key): key is string => typeof key === "string" && valid.test(key));
  } catch {
    return [];
  }
}

export function markReceipt(owner: string, key: string, pending: boolean, store = tabStorage()) {
  if (!store || !valid.test(key)) return;
  const keys = unconfirmed(owner, store).filter((k) => k !== key);
  if (pending) keys.push(key);
  try {
    if (keys.length) store.setItem(keyFor(owner), JSON.stringify(keys));
    else store.removeItem(keyFor(owner));
  } catch {
    // A full or disabled browser store cannot change a server submission.
  }
}
