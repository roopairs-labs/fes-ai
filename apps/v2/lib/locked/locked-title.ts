import { isSealed, open } from "./crypto";

/* How a locked thread's title is drawn, in one place: the sidebar row, the
   search modal and the tab title all go through here. The rule is simple and
   fails safe: the real name shows only when it opened cleanly to readable
   text; anything else (no key yet, a wrong or rotated key, a damaged
   envelope, an empty name, text that is still an envelope) draws the
   neutral placeholder. Never ciphertext, never a blank row, never a throw. */

/** What a locked thread is called anywhere without its key. Matches the
 *  server's own placeholder (convex/lockedThreads.ts). */
export const LOCKED_THREAD_TITLE = "Locked chat";

/** A decrypted title cleaned for display, or null when it isn't usable. */
export function usableOpenedTitle(name: unknown): string | null {
  if (typeof name !== "string") return null;
  const cleaned = name.replace(/\s+/g, " ").trim();
  if (cleaned.length === 0 || isSealed(cleaned)) return null;
  return cleaned;
}

/** Open a sealed title, or null if it won't open. Never throws. */
export async function openTitleOrNull(
  key: CryptoKey,
  envelope: string | null | undefined,
): Promise<string | null> {
  if (!envelope) return null;
  try {
    return usableOpenedTitle(await open(key, envelope));
  } catch {
    return null;
  }
}

/** The title to draw for a thread row: the opened name for a locked thread
 *  when there is one, else a title that is safe to show. */
export function threadDisplayTitle(
  thread: { locked?: boolean; title: string },
  opened: string | null | undefined,
): string {
  if (!thread.locked) return thread.title;
  const real = usableOpenedTitle(opened);
  if (real) return real;
  // The server holds the placeholder for a locked thread. A blank title or
  // one that is an envelope (an older server's fallback) never reaches the
  // screen.
  return usableOpenedTitle(thread.title) ?? LOCKED_THREAD_TITLE;
}
