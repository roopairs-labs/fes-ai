/* Who an open Orders dialog belongs to. A shared tablet changes hands, so an
   unsent request (or an order someone opened) belongs to one person on one
   team, not to the screen. No React and no Convex imports, so bun tests run
   it directly. */

/** The signed-in person and their workspace, from the overview query. */
export function formOwner(overview: { workspaceId: string; userId: string } | null | undefined): string | null {
  return overview ? `${overview.workspaceId}:${overview.userId}` : null;
}

/** What to bind to next, and whether whatever is open must close.
 *  - Signing out forgets an owned dialog, so whoever signs in next never
 *    gets it back.
 *  - A different person or workspace closes it.
 *  - No answer yet (loading) keeps it: a form opened before the first
 *    answer, like a chat handoff that lands before sign-in, binds to the
 *    first owner seen. */
export function rebindForm(
  bound: string | null,
  current: string | null,
  signedOut: boolean,
): { bound: string | null; close: boolean } {
  if (signedOut) return { bound: null, close: bound !== null };
  if (current === null || current === bound) return { bound, close: false };
  return { bound: current, close: bound !== null };
}
