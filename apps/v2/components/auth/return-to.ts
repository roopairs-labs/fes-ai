/* Google sign-in leaves the app for Clerk and Google and comes back on a
   fresh page. The page the person started from rides along in this tab's
   sessionStorage, never in a URL handed to Clerk or Google: an invite path
   carries its token and an order link carries its payload in the hash. */

const KEY = "fes:auth-return-to";
const CALLBACK_PATH = "/sso-callback";
const HOME = "/";

type ReturnStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
type Here = Pick<Location, "pathname" | "search" | "hash">;

/** A same-origin path (with query and hash) to land on, or "/". Anything
 *  that resolves off this origin, or back onto the callback, becomes "/". */
export function safeReturnTo(raw: string | null | undefined, origin: string): string {
  if (!raw?.startsWith("/")) return HOME;
  let url: URL;
  try {
    url = new URL(raw, origin);
  } catch {
    return HOME;
  }
  /* "/.//evil.com" parses same-origin but normalizes to "//evil.com", which
     a later navigation would read as another host. */
  if (url.origin !== origin || url.pathname.startsWith("//") || url.pathname === CALLBACK_PATH) {
    return HOME;
  }
  return `${url.pathname}${url.search}${url.hash}`;
}

/* Touching `sessionStorage` itself can throw (storage blocked), so every
   access sits inside the try. */

/** Called right before leaving for Google. */
export function rememberReturnTo(here: Here, storage?: ReturnStorage): void {
  try {
    (storage ?? sessionStorage).setItem(KEY, `${here.pathname}${here.search}${here.hash}`);
  } catch {
    // Storage off (private mode, quota): the person lands on "/" as before.
  }
}

/** Where the callback should send the person, checked against `origin`. */
export function readReturnTo(origin: string, storage?: ReturnStorage): string {
  try {
    return safeReturnTo((storage ?? sessionStorage).getItem(KEY), origin);
  } catch {
    return HOME;
  }
}

export function forgetReturnTo(storage?: ReturnStorage): void {
  try {
    (storage ?? sessionStorage).removeItem(KEY);
  } catch {
    // Nothing stored to clean up.
  }
}
