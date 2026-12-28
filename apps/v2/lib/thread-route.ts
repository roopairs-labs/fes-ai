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
 *  Never decided from the sidebar summary, which leaves out incognito.
 *
 *  The address moves on a moment before the page does (lib/view.tsx). A chat
 *  deleted from its own page is gone by then, and isn't missed on the way out. */
export function threadRouteState(
  routeThreadId: string | null,
  exists: boolean | undefined,
  address?: string,
): ThreadRouteState {
  if (routeThreadId === null) return "none";
  if (exists === false && address && !address.startsWith("/thread/")) return "loading";
  if (exists === undefined) return "loading";
  return exists ? "found" : "missing";
}

/** Why a send must not go out for this route, or null when it may. A
 *  missing chat has no composer at all; one still being looked up holds
 *  the send (the composer keeps the draft) rather than posting to an id
 *  that may not exist. Home, incognito and a found chat (an owned
 *  incognito chat opened by URL included) send as usual. */
export function chatSubmitBlock(
  state: ThreadRouteState,
): "missing" | "loading" | null {
  if (state === "missing") return "missing";
  if (state === "loading") return "loading";
  return null;
}

/** The composer dock is hidden on a confirmed missing chat. */
/**
 * Whether a new chat's send, landing late, may still open that chat: only
 * while the user is still on the page the send started from. Anywhere else
 * (another chat, a locked chat, Settings) it just shows up in the sidebar.
 */
export function mayOpenSentThread(
  sentFrom: string | null,
  now: string | null,
): boolean {
  return sentFrom !== null && sentFrom === now;
}

export function showComposerFor(state: ThreadRouteState): boolean {
  return state !== "missing";
}
