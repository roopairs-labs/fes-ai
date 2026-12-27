/* Which public locator sources manufacturer_locator may call.

   The terms stance for each source is recorded in packages/connectors/README.md
   ("Connectors and terms") and in each connector's `terms` field. A source is
   ON only when its terms were judged "allowed" there. An "unclear" source
   stays OFF ("Off pending a terms check.") until someone reads its terms again
   and flips it here on purpose. Blocked sources (terms or robots.txt forbid
   automation or reuse, e.g. Hobart, Hoshizaki) have no fetch code and are not listed. */

export type SourceSwitch = {
  enabled: boolean;
  /** Why it is on or off, in plain words. Shown to the model when it is off. */
  reason: string;
};

const ALLOWED = "Terms judged allowed: robots.txt allows the locator call and no website terms ban automation or reuse.";

export const LOCATOR_SOURCES: Readonly<Record<string, SourceSwitch>> = {
  cfesa: {
    enabled: true,
    reason: "Terms judged allowed: robots.txt blocks only /wp-admin and no terms page bans automation.",
  },
  "true-mfg": {
    enabled: true,
    reason: "Terms judged allowed: robots.txt allows the locator call and the terms have no anti-automation clause.",
  },
  "alto-shaam": { enabled: true, reason: ALLOWED },
  pitco: { enabled: true, reason: ALLOWED },
  southbend: { enabled: true, reason: ALLOWED },
  rational: { enabled: true, reason: ALLOWED },
  "ice-o-matic": { enabled: true, reason: ALLOWED },
  jackson: { enabled: true, reason: ALLOWED },
};

/** Spacing between requests to one host, across every action. */
export const LOCATOR_HOST_INTERVAL_MS = 2_000;

/** The longest one request waits for its host slot before the source is reported as busy. */
export const LOCATOR_MAX_GATE_WAIT_MS = 30_000;

/** How long one lookup may take. The chat gives up on it after 45 s (LOCATOR_TOOL_DEADLINE_MS in
 *  inference/stream.ts), so it ends before that, shows what it has and gives its leases back. */
export const LOCATOR_LOOKUP_LIMIT_MS = 40_000;

/** A robots.txt Crawl-delay above this is capped for the shared gate (and the wait cap still applies). */
export const LOCATOR_MAX_HOST_INTERVAL_MS = 60_000;

/** How long a locator answer, a full list, a geocode or a robots.txt is reused. */
export const LOCATOR_CACHE_TTL_MS = 24 * 60 * 60 * 1_000;

/** Bigger values are not cached (a Convex document tops out at 1 MiB). */
export const LOCATOR_CACHE_MAX_BYTES = 800_000;

/** Other names people type for a brand a connector knows. Keys are lowercase letters and digits only. */
export const BRAND_ALIASES: Readonly<Record<string, string>> = {
  truemanufacturing: "True",
  truemfg: "True",
  truerefrigeration: "True",
  hobartcorp: "Hobart",
  hobartservice: "Hobart",
  hoshizakiamerica: "Hoshizaki",
  pitcofrialator: "Pitco",
  rationalag: "Rational",
  rationalusa: "Rational",
  icematic: "Ice-O-Matic",
  jacksonwws: "Jackson",
  jacksonwarewashing: "Jackson",
  jacksonwarewashingsystems: "Jackson",
  southbendnc: "Southbend",
};

export function isSourceEnabled(id: string): boolean {
  return LOCATOR_SOURCES[id]?.enabled === true;
}
