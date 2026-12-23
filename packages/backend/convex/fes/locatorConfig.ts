/* Which public locator sources manufacturer_locator may call.

   The terms stance for each source is recorded in packages/connectors/README.md
   ("Connectors and terms") and in each connector's `terms` field. A source is
   ON only when its terms were judged "allowed" there. Every "unclear" source
   stays OFF until someone reads its terms again and flips it here on purpose.
   Blocked sources have no fetch code at all and are not listed. */

export type SourceSwitch = {
  enabled: boolean;
  /** Why it is on or off, in plain words. Shown to the model when it is off. */
  reason: string;
};

export const LOCATOR_SOURCES: Readonly<Record<string, SourceSwitch>> = {
  cfesa: {
    enabled: true,
    reason: "Terms judged allowed: robots.txt blocks only /wp-admin and no terms page bans automation.",
  },
  "true-mfg": {
    enabled: true,
    reason: "Terms judged allowed: robots.txt allows the locator call and the terms have no anti-automation clause.",
  },
  hobart: {
    enabled: false,
    reason: "Off pending a terms check (terms unclear).",
  },
  "alto-shaam": {
    enabled: false,
    reason: "Off pending a terms check (terms unclear).",
  },
  hoshizaki: {
    enabled: false,
    reason: "Off pending a terms check (terms unclear).",
  },
  pitco: {
    enabled: false,
    reason: "Off pending a terms check (terms unclear).",
  },
};

/** Spacing between requests to one host, across every action. */
export const LOCATOR_HOST_INTERVAL_MS = 2_000;

/** The longest one request waits for its host slot before the source is reported as busy. */
export const LOCATOR_MAX_GATE_WAIT_MS = 30_000;

/** A robots.txt Crawl-delay above this is capped for the shared gate (and the wait cap still applies). */
export const LOCATOR_MAX_HOST_INTERVAL_MS = 60_000;

/** How long a locator answer, a full list or a geocode is reused. */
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
};

export function isSourceEnabled(id: string): boolean {
  return LOCATOR_SOURCES[id]?.enabled === true;
}
