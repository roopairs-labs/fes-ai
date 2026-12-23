import { isRunnable, type BlockedSource, type Connector, type RegistryEntry } from "./connector";
import { altoShaam } from "./connectors/alto-shaam";
import { pitco, southbend } from "./connectors/bullseye";
import { cfesa } from "./connectors/cfesa";
import { iceOMatic } from "./connectors/ice-o-matic";
import { jackson } from "./connectors/jackson";
import { rational } from "./connectors/rational";
import { trueMfg } from "./connectors/true-mfg";
import { ConnectorBlockedError } from "./core/errors";

function blocked(
  id: string,
  name: string,
  homepage: string,
  reason: string,
  checkedOn = "2026-12-22",
): BlockedSource {
  return { id, name, homepage, terms: { status: "blocked", checkedOn, reason } };
}

const RECHECKED = "2026-12-23";

/** ITW Food Equipment Group's Terms of Use cover hobartcorp.com, vulcanequipment.com and traulsen.com. */
const ITW_TERMS =
  'ITW Food Equipment Group Terms of Use (https://www.itwfoodequipment.com/notices-and-policies/terms-use): "You may not copy, modify, create derivative works of, publicly display or perform, republish, store, transmit or distribute any of the material on this site without the prior written consent of ITWFEG" and use is limited to "your use of ITWFEG\'s products and services". Reuse of the locator data needs ITW\'s written consent.';

/** Welbilt (Ali Group) brand sites share one Terms of Use with an anti-automation clause. */
function welbiltTerms(termsUrl: string): string {
  return `Terms of Use (${termsUrl}): you agree not to "Use any robot, spider or other automatic device, process or means to access the Site for any purpose" and "must not reproduce ... republish, download, store or transmit any of the material on our Site".`;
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
    "robots.txt is `User-agent: * Disallow: /` (re-checked 2026-12-23).",
    RECHECKED,
  ),
  blocked(
    "middleby-advantage",
    "Middleby Advantage Find Authorized Service",
    "https://www.middlebyadvantage.com/",
    "robots.txt `Disallow: */search$` matches the search path, and the site runs on the Parts Town platform.",
  ),
  blocked("hobart", "Hobart Find Service", "https://www.hobartcorp.com/locations?s=342", ITW_TERMS, RECHECKED),
  blocked("vulcan", "Vulcan service locations", "https://www.vulcanequipment.com/service", ITW_TERMS, RECHECKED),
  blocked("traulsen", "Traulsen", "https://www.traulsen.com/", ITW_TERMS, RECHECKED),
  blocked(
    "hoshizaki",
    "Hoshizaki service rep locator",
    "https://www.hoshizakiamerica.com/locate-service-rep/",
    'Website Terms of Use (https://www.hoshizakiamerica.com/accessibility-statement/) protect the site\'s "data compilations" and say: "You are strictly prohibited from reproducing, republishing, copying, transmitting, distributing in any form, or by any means", except personal non-commercial use.',
    RECHECKED,
  ),
  blocked("frymaster", "Frymaster", "https://www.frymaster.com/", welbiltTerms("https://www.frymaster.com/terms-of-use"), RECHECKED),
  blocked("garland", "Garland", "https://www.garland-group.com/", welbiltTerms("https://www.garland-group.com/terms-of-use"), RECHECKED),
  blocked("cleveland", "Cleveland Range", "https://www.clevelandrange.com/", welbiltTerms("https://www.clevelandrange.com/terms-of-use/"), RECHECKED),
  blocked("delfield", "Delfield", "https://www.delfield.com/", welbiltTerms("https://www.delfield.com/terms-and-conditions/"), RECHECKED),
  blocked("scotsman", "Scotsman Ice Systems", "https://www.scotsman-ice.com/", welbiltTerms("https://www.scotsman-ice.com/terms-of-use/"), RECHECKED),
  blocked("beverage-air", "Beverage-Air", "https://www.beverage-air.com/", welbiltTerms("https://www.beverage-air.com/terms-of-use"), RECHECKED),
];

export const CONNECTORS: readonly Connector[] = [
  cfesa,
  altoShaam,
  trueMfg,
  pitco,
  southbend,
  rational,
  iceOMatic,
  jackson,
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
