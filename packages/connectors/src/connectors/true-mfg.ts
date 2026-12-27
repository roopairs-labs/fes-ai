import { z } from "zod";
import type { Connector, Where } from "../connector";
import { looseNumber, looseString, parseWith } from "../core/parse";
import { clean, decodeEntities, joinAddress, toCoordinate, toPhone, toWebsite } from "../core/text";
import type { Listing } from "../types";

const SOURCE = "true-mfg";
/** The locator as people use it. Companies link here, since the search below answers with raw data. */
export const TRUE_PAGE_URL = "https://www.truemfg.com/support/service-locator/";
const MAX_RESULTS = 50;

/** WP Store Locator search, as the service locator page calls it. */
export function trueStoreSearchUrl(where: Pick<Where, "point" | "radiusMiles">): string {
  const params = new URLSearchParams({
    action: "store_search",
    lat: String(where.point.lat),
    lng: String(where.point.lng),
    max_results: String(MAX_RESULTS),
    search_radius: String(Math.round(where.radiusMiles)),
    distance_unit: "mi",
  });
  return `https://www.truemfg.com/wp-admin/admin-ajax.php?${params.toString()}`;
}

const TrueRow = z.object({
  id: z.union([z.number(), z.string()]),
  store: z.string(),
  address: looseString,
  address2: looseString,
  city: looseString,
  state: looseString,
  zip: looseString,
  lat: looseNumber,
  lng: looseNumber,
  phone: looseString,
  url: looseString,
  terms: looseString,
});
export type TrueRow = z.output<typeof TrueRow>;

export function parseTrueStoreSearch(data: unknown): TrueRow[] {
  return parseWith(SOURCE, z.array(TrueRow), data);
}

export function normalizeTrue(rows: TrueRow[], seenAt: string): Listing[] {
  return rows.map((row) => {
    const terms = clean(row.terms);
    const stateZip = [clean(row.state), clean(row.zip)].filter(Boolean).join(" ");
    return {
      source: SOURCE,
      sourceUrl: TRUE_PAGE_URL,
      seenAt,
      kind: "service_agent",
      name: decodeEntities(row.store).trim(),
      address: joinAddress([row.address, row.address2, row.city, stateZip]),
      lat: toCoordinate(row.lat, 90),
      lng: toCoordinate(row.lng, 180),
      phone: toPhone(row.phone),
      website: toWebsite(row.url),
      brands: ["True"],
      evidenceLabel: terms ? `Listed by True (${terms})` : "Listed by True",
    };
  });
}

export const trueMfg: Connector = {
  id: SOURCE,
  name: "True service locator",
  homepage: TRUE_PAGE_URL,
  terms: {
    status: "allowed",
    checkedOn: "2026-12-22",
    note: "robots.txt allows everything with Crawl-delay 10. The terms page has no anti-automation text.",
  },
  brands: ["True"],
  kinds: ["service_agent"],
  coverage: "near_point",
  needsZip: false,
  async fetch(ctx, where) {
    return normalizeTrue(parseTrueStoreSearch(await ctx.http.json(trueStoreSearchUrl(where))), ctx.seenAt);
  },
};
