/* Deletes the page was left on before the server had answered, by person. A
   browser can drop what a page sends on its way out, so that person's next
   visit sends them again (components/unsent-deletes.tsx). */
const keyFor = (userId: string) => `unsent-deletes:${userId}`;

export function readUnsentDeletes(userId: string): string[] {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(keyFor(userId)) ?? "[]");
    return Array.isArray(ids) ? ids.filter((id) => typeof id === "string") : [];
  } catch {
    return [];
  }
}

export function keepUnsentDeletes(userId: string, ids: string[]) {
  try {
    if (ids.length > 0) localStorage.setItem(keyFor(userId), JSON.stringify([...new Set(ids)]));
    else localStorage.removeItem(keyFor(userId));
  } catch {
    /* Storage may be unavailable. The delete itself was still sent. */
  }
}
