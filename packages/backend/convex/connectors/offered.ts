import type { ComposioToolkit } from "./composioApi";

// Which of Composio's apps people can use here, and how they connect them.
// Every app is in unless it's left out below, so one that Composio adds
// tomorrow needs nothing from us.

/** Apps that act on Composio's account or ours, not the person's. */
const NOT_THE_PERSONS: ReadonlySet<string> = new Set([
  // Composio's own controls, and its test app.
  "composio",
  "composio_search",
  "test_app",
  // Composio bills Google Maps in credits from the first call, outside
  // Instant, so `instant: false` doesn't stop it (composio.dev/pricing/platform,
  // December 27, 2026). Google Super has the same Maps tools, and the rest of
  // it is in Gmail, Calendar, Drive and the others.
  "google_maps",
  "googlesuper",
]);

/**
 * Apps with no sign-in whose tools only look up public information. We read
 * the tools of every such app on December 27, 2026. The rest keep what they are
 * given, or change something, on an account that isn't the person's. A new one
 * stays out until somebody reads its tools.
 */
const PUBLIC_INFORMATION: ReadonlySet<string> = new Set([
  "alltrails_mcp",
  "astro_docs_mcp",
  "clarity_ai_mcp",
  "cloudflare_docs_mcp",
  "cve_now_mcp",
  "deepwiki_mcp",
  "defillama",
  "dice_mcp",
  "gleif",
  "godaddy_mcp",
  "granted_mcp",
  "hackernews",
  "inspo_mcp",
  "ixigo_mcp",
  "microsoft_learn_mcp",
  "mospi_mcp",
  "nse_mcp",
  "osv",
  "pophive_mcp",
  "resortlife_travel_mcp",
  "seat_geek",
  "taskrabbit_mcp",
  "trivago_mcp",
  "viator_mcp",
  "zillow_mcp",
  "ziprecruiter_mcp",
]);

export function isOffered({ slug, noAuth }: Pick<ComposioToolkit, "slug" | "noAuth">): boolean {
  return !NOT_THE_PERSONS.has(slug) && (!noAuth || PUBLIC_INFORMATION.has(slug));
}

/** Composio's names for the ways to connect, in plain words. The first one an
 *  app has is the one its card shows. */
const SIGN_IN_NAMES: readonly (readonly [scheme: string, name: string])[] = [
  ["OAUTH2", "OAuth"],
  ["OAUTH1", "OAuth"],
  ["DCR_OAUTH", "OAuth"],
  ["API_KEY", "API key"],
  ["BEARER_TOKEN", "Access token"],
  ["BASIC", "Username and password"],
  ["BASIC_WITH_JWT", "Username and password"],
  ["S2S_OAUTH2", "Client ID and secret"],
  ["GOOGLE_SERVICE_ACCOUNT", "Service account"],
  ["SERVICE_ACCOUNT", "Service account"],
];

/** How people connect an app, given the ways that work today. Undefined when
 *  Composio doesn't say, or says something we have no words for. */
export function signInName(working: readonly string[], noAuth: boolean): string | undefined {
  if (noAuth) return "No sign-in";
  return SIGN_IN_NAMES.find(([scheme]) => working.includes(scheme))?.[1];
}
