import type { Id } from "@whirl/backend/convex/_generated/dataModel";

/* Between a host app's pass and the page that signs the person in, the sign-in
   ticket waits in a cookie that no script can read. */

/** How long someone has to answer when another account is signed in. Clerk stops
 *  taking the ticket at the same moment. */
export const TICKET_SECONDS = 120;
/** A ticket that took longer to make is thrown away. Convex counts on both: a
 *  session made after them isn't from the ticket (hostApps/sessions.ts). */
export const MAKE_TICKET_MS = 30_000;

export type WaitingTicket = {
  /** Gone once the page has taken it. */
  ticket?: string;
  /** Our record of this sign-in, which the new session is tied to. */
  arrival: Id<"hostSessions">;
  /** Whose account it opens. */
  userId: string;
  /** The app they came from, as people call it. */
  app: string;
};

/** Browsers take the __Host- name only from this exact site over https, so no
 *  other site can plant one. A local http server can't use it. */
function cookieFor(request: Request) {
  const local = new URL(request.url).hostname === "localhost";
  return local
    ? { name: "fes_host_sign_in", rules: "Path=/; HttpOnly; SameSite=Strict" }
    : { name: "__Host-fes_host_sign_in", rules: "Path=/; HttpOnly; SameSite=Strict; Secure" };
}

export function keepTicket(request: Request, waiting: WaitingTicket): string {
  const { name, rules } = cookieFor(request);
  return `${name}=${encodeURIComponent(JSON.stringify(waiting))}; Max-Age=${TICKET_SECONDS}; ${rules}`;
}

export function dropTicket(request: Request): string {
  const { name, rules } = cookieFor(request);
  return `${name}=; Max-Age=0; ${rules}`;
}

export function readTicket(request: Request): WaitingTicket | null {
  const { name } = cookieFor(request);
  const cookies = request.headers.get("cookie")?.split("; ") ?? [];
  const value = cookies.find((cookie) => cookie.startsWith(`${name}=`))?.slice(name.length + 1);
  if (!value) return null;
  try {
    return JSON.parse(decodeURIComponent(value)) as WaitingTicket;
  } catch {
    return null;
  }
}
