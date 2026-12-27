/* The sign-in popups report back with a `mcp-oauth` message. Two kinds of
   page send it:
   - the app's own /connectors/verify page, where a custom MCP server's
     sign-in and Composio's verified flow finish;
   - the Composio and MCP OAuth callbacks (the MCP one only when the provider
     refused), served by Convex HTTP actions, so they post from the
     deployment's site origin (`*.convex.site`, or
     NEXT_PUBLIC_CONVEX_SITE_URL).
   Any other window could post the same shape, so a message counts only from
   one of those origins and only with a well-formed payload. */

export type OAuthResultMessage = { ok: boolean; error?: string };

function originOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/** Where Convex's HTTP actions live, resolved the same way as the locked
 *  stream (lib/locked/stream.ts): the configured site URL, else the stock
 *  `.convex.cloud` to `.convex.site` mapping. */
export function convexSiteOrigin(
  site: string | undefined = process.env.NEXT_PUBLIC_CONVEX_SITE_URL,
  cloud: string | undefined = process.env.NEXT_PUBLIC_CONVEX_URL,
): string | null {
  const configured = originOf(site);
  if (configured) return configured;
  if (!cloud) return null;
  const host = originOf(cloud);
  return host?.endsWith(".convex.cloud")
    ? host.replace(/\.convex\.cloud$/, ".convex.site")
    : null;
}

/** The origins a sign-in result may come from: the app and Convex's site. */
export function oauthMessageOrigins(
  appOrigin: string,
  siteOrigin: string | null = convexSiteOrigin(),
): string[] {
  return siteOrigin && siteOrigin !== appOrigin ? [appOrigin, siteOrigin] : [appOrigin];
}

/** The sign-in result in a `message` event, or null when it came from
 *  another origin or isn't a `mcp-oauth` message. */
export function readOAuthMessage(
  event: { origin: string; data: unknown },
  allowedOrigins: readonly string[],
): OAuthResultMessage | null {
  if (!allowedOrigins.includes(event.origin)) return null;
  const data = event.data;
  if (!data || typeof data !== "object" || (data as { type?: unknown }).type !== "mcp-oauth") {
    return null;
  }
  const payload = data as { ok?: unknown; error?: unknown };
  return {
    ok: payload.ok === true,
    error: typeof payload.error === "string" ? payload.error : undefined,
  };
}
