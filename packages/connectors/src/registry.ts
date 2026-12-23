import { isRunnable, type BlockedSource, type Connector, type RegistryEntry } from "./connector";
import { altoShaam } from "./connectors/alto-shaam";
import { pitco } from "./connectors/bullseye";
import { cfesa } from "./connectors/cfesa";
import { hobart } from "./connectors/hobart";
import { hoshizaki } from "./connectors/hoshizaki";
import { trueMfg } from "./connectors/true-mfg";
import { ConnectorBlockedError } from "./core/errors";

const CHECKED_ON = "2026-12-22";

function blocked(id: string, name: string, homepage: string, reason: string): BlockedSource {
  return { id, name, homepage, terms: { status: "blocked", checkedOn: CHECKED_ON, reason } };
}

/** Sources we researched and must not automate. Listed so nobody builds them by accident. */
export const BLOCKED_SOURCES: readonly BlockedSource[] = [
  blocked(
    "welbilt-kitchencare",
    "Welbilt KitchenCare service locator",
    "https://welbilt.my.site.com/kitchencarelocator/",
    'welbilt.com terms forbid using "any robot, spider or other automatic device" to access the site. Ask Welbilt for written permission.',
  ),
  blocked(
    "parts-town",
    "Parts Town",
    "https://www.partstown.com/",
    'Terms ban robots, scraping and "systematic or automated data collection" without written consent; robots.txt blocks search and availability. Partner route only.',
  ),
  blocked(
    "allpoints",
    "AllPoints Foodservice Parts and Supplies",
    "https://www.allpointsfps.com/",
    "Terms ban data mining, robots and scrapers; robots.txt blocks /brands and search.php. Partner route only.",
  ),
  blocked(
    "webstaurantstore",
    "WebstaurantStore",
    "https://www.webstaurantstore.com/",
    'Terms ban "any robot, spider ... including monitoring or copying"; robots.txt blocks search and /api/.',
  ),
  blocked(
    "henny-penny",
    "Henny Penny service locator",
    "https://www.hennypenny.com/",
    "robots.txt is `User-agent: * Disallow: /`.",
  ),
  blocked(
    "middleby-advantage",
    "Middleby Advantage Find Authorized Service",
    "https://www.middlebyadvantage.com/",
    "robots.txt `Disallow: */search$` matches the search path, and the site runs on the Parts Town platform.",
  ),
];

export const CONNECTORS: readonly Connector[] = [
  cfesa,
  hobart,
  altoShaam,
  hoshizaki,
  trueMfg,
  pitco,
];

export const REGISTRY: readonly RegistryEntry[] = [...CONNECTORS, ...BLOCKED_SOURCES];

export class UnknownConnectorError extends Error {
  constructor(id: string) {
    super(`No connector named "${id}"`);
    this.name = "UnknownConnectorError";
  }
}

/** Look up a source we may run. Blocked sources throw instead of returning. */
export function getConnector(id: string): Connector {
  const entry = REGISTRY.find((e) => e.id === id);
  if (!entry) throw new UnknownConnectorError(id);
  if (!isRunnable(entry)) throw new ConnectorBlockedError(entry.id, entry.terms.reason);
  return entry;
}
