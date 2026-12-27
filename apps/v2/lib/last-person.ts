import { forgetCachedWrites } from "./idle-storage";
import { withPostHog } from "./posthog";

/* Most of what the app saves in a browser has nobody's name on it: chats,
   connected apps, picks. So it goes when the person does, and the next one
   starts clean. */

/** Who was signed in last. The sidebar reads it too (lib/thread-cache.ts). */
const LAST_PERSON = "thread-list:last-user";

/* What isn't about the last person's account. Everything else goes, so what a
   later version saves is covered without a line here. */
const STAYS = [
  // How the app looks on this device.
  /^(theme|accent|canvas-tint|units|sidebar-collapsed|sidebar-width|document-panel-width|announcement:open-source)$/,
  // Settings with no other copy.
  /^(show-stats|ask-before-big-paste|home-suggestions)$/,
  // Saved under the person's own id: "Not now" on the menu offer, the key that
  // stops an interrupted purchase request from being sent twice, and the chats
  // they deleted that our server hasn't heard about yet.
  /^(module-setup-dismissed|fes:unconfirmed-orders|unsent-deletes):/,
  // One visit is counted once.
  /^funnel:/,
  // Clerk's own, such as __clerk_environment and the lock its tabs share.
  /clerk/,
];

function empty(store: Storage): void {
  const keys = Array.from({ length: store.length }, (_, index) => store.key(index) ?? "");
  for (const key of keys) {
    if (key !== LAST_PERSON && !STAYS.some((stays) => stays.test(key))) store.removeItem(key);
  }
}

/** Empties what was saved here. Whose it was stays, so the next page empties
 *  again whatever this one was still about to save. */
export function forgetSaved(): void {
  forgetCachedWrites();
  /* It would save their name and email again from memory. */
  withPostHog((posthog) => posthog.reset());
  try {
    empty(localStorage);
    empty(sessionStorage);
  } catch {
    // Storage is off, so there is nothing in it.
  }
}

/** Clerk has said who is signed in, if anyone. Empties what somebody else saved
 *  here and remembers this person instead. What a visitor saved stays: before
 *  them there was nobody. A page that hears late that `left` is gone leaves the
 *  name of whoever came next. */
export function forgetLastPerson(userId: string | null, left: string | null = null): void {
  try {
    const last = localStorage.getItem(LAST_PERSON);
    if (last === userId || (left && last !== left)) return;
    if (last) forgetSaved();
    if (userId) localStorage.setItem(LAST_PERSON, userId);
    else localStorage.removeItem(LAST_PERSON);
  } catch {
    // Storage is off, so there is nothing in it.
  }
}
