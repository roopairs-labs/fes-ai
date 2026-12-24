/* What the /thread/<id> URL points at, decided without throwing. The id
   comes from the address bar, so it can be a typo, a truncated link, a
   deleted chat or someone else's. Every one of those reads as "missing":
   the main pane says the chat isn't there and the rest of the app (the
   sidebar above all) carries on. */

/** A loose shape check for a Convex document id: lowercase letters and
 *  digits of a plausible length. It only screens out what plainly isn't an
 *  id ("typo", punctuation, capitals) so no query is issued for it; the
 *  server decides the rest (threads:getForCurrentUser normalizes the id and
 *  answers null for anything that isn't the caller's thread). */
export function looksLikeConvexId(id: string): boolean {
  return /^[0-9a-z]{16,64}$/.test(id);
}

export type ThreadRouteState = "none" | "loading" | "found" | "missing";

/** `exists` is useThreadExists's answer: undefined while unknown, false
 *  only on an explicit "no such chat for you" (or an id that isn't one).
 *  Never decided from the sidebar summary, which leaves out incognito. */
export function threadRouteState(
  routeThreadId: string | null,
  exists: boolean | undefined,
): ThreadRouteState {
  if (routeThreadId === null) return "none";
  if (exists === undefined) return "loading";
  return exists ? "found" : "missing";
}
