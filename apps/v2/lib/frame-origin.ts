/* The app's own origin for the artifact frame's CSP.

   A frame embedded with `sandbox="allow-scripts"` and no `allow-same-origin`
   runs in an opaque origin, and WebKit (Safari and every iOS browser)
   resolves CSP `'self'` against that opaque origin, so the frame's own
   runtime script is refused (WebKit bug 316847). The artifact frame's CSP
   therefore names the real origin next to `'self'`; the Mermaid frame uses a
   nonce instead (lib/mermaid-frame.ts).

   The origin comes from the request (forwarded host and proto first, as on
   Vercel, then the request URL), but only when it is one we serve from: the
   site URL, this deployment's own Vercel hosts, or localhost. Anything else
   (a spoofed Host) gets the site URL, so a request can't add an arbitrary
   script origin. */

import { SITE_URL } from "./site";

/** VERCEL_URL, VERCEL_BRANCH_URL and VERCEL_PROJECT_PRODUCTION_URL: this
 *  deployment's own hosts, set by Vercel at runtime. */
type Env = Record<string, string | undefined>;

const LOCAL = /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/;

function originOf(value: string): string | null {
  try {
    const { origin } = new URL(value);
    return origin === "null" ? null : origin;
  } catch {
    return null;
  }
}

const firstValue = (header: string | null) => header?.split(",")[0]?.trim() || null;

export function frameOrigin(request: Request, env: Env = process.env, siteUrl: string = SITE_URL): string {
  const site = originOf(siteUrl) ?? "http://localhost:3000";
  const allowed = new Set([site]);
  for (const host of [env.VERCEL_URL, env.VERCEL_BRANCH_URL, env.VERCEL_PROJECT_PRODUCTION_URL]) {
    const origin = host ? originOf(`https://${host}`) : null;
    if (origin) allowed.add(origin);
  }
  const candidates: (string | null)[] = [];
  const host = firstValue(request.headers.get("x-forwarded-host"));
  if (host) {
    const proto = firstValue(request.headers.get("x-forwarded-proto")) ?? new URL(request.url).protocol.replace(":", "");
    candidates.push(originOf(`${proto}://${host}`));
  }
  candidates.push(originOf(request.url));
  for (const origin of candidates) {
    if (origin && (allowed.has(origin) || LOCAL.test(origin))) return origin;
  }
  return site;
}
