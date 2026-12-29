import type { ConnectionState } from "convex/browser";

/* Requests the app makes on its own, that nobody loses anything by leaving
   behind: refreshing what it keeps, checking what is already saved. Actions
   only, and each is counted until it settles. */

let running = 0;

export function inBackground<T>(action: Promise<T>): Promise<T> {
  running += 1;
  return action.finally(() => {
    running -= 1;
  });
}

/** Whether closing the page now could lose something a person did. */
export function hasUnsavedRequests({ inflightMutations, inflightActions }: ConnectionState): boolean {
  return inflightMutations > 0 || inflightActions > running;
}
