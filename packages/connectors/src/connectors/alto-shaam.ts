import { z } from "zod";
import type { Connector, ConnectorContext } from "../connector";
import { looseNumber, looseString, parseWith } from "../core/parse";
import { clean, joinAddress, toCoordinate, toPhone, toWebsite } from "../core/text";
import type { Listing, ListingKind } from "../types";

const SOURCE = "alto-shaam";
/** The page with the search and the map. Companies link here, since the data below isn't made to be read. */
export const ALTO_SHAAM_PAGE_URL = "https://www.alto-shaam.com/en/how-to-buy";
export const ALTO_SHAAM_DATA_URL = "https://www.alto-shaam.com/en-US/RsdListing/GetData";

/** Same request the page's rsd-listing.js makes: POST, no body, XHR header (without it the site returns HTML). */
export const ALTO_SHAAM_REQUEST = {
  method: "POST",
  headers: { "x-requested-with": "XMLHttpRequest", accept: "application/json" },
} as const;

const RSD_TYPES: Record<string, { kind: ListingKind; label: string }> = {
  ServiceAgent: { kind: "service_agent", label: "Service Agent" },
  Dealer: { kind: "dealer", label: "Dealer" },
  Rep: { kind: "rep", label: "Rep" },
};

const AltoShaamRow = z.object({
  name: z.string(),
  street: looseString,
  city: looseString,
  phone: looseString,
  phone2: looseString,
  website: looseString,
  lat: looseNumber,
  long: looseNumber,
  rsdType: z.string(),
});
export type AltoShaamRow = z.output<typeof AltoShaamRow>;

export function parseAltoShaam(data: unknown): AltoShaamRow[] {
  return parseWith(SOURCE, z.array(AltoShaamRow), data);
}

export function normalizeAltoShaam(rows: AltoShaamRow[], seenAt: string): Listing[] {
  return rows.flatMap((row): Listing[] => {
    const type = RSD_TYPES[row.rsdType];
    if (!type) return [];
    return [
      {
        source: SOURCE,
        sourceUrl: ALTO_SHAAM_PAGE_URL,
        seenAt,
        kind: type.kind,
        name: clean(row.name) ?? row.name,
        address: joinAddress([row.street, row.city]),
        lat: toCoordinate(row.lat, 90),
        lng: toCoordinate(row.long, 180),
        phone: toPhone(row.phone) ?? toPhone(row.phone2),
        website: toWebsite(row.website),
        brands: ["Alto-Shaam"],
        evidenceLabel: `Listed by Alto-Shaam (${type.label})`,
      },
    ];
  });
}

async function loadAll(ctx: ConnectorContext): Promise<Listing[]> {
  return normalizeAltoShaam(
    parseAltoShaam(await ctx.http.json(ALTO_SHAAM_DATA_URL, ALTO_SHAAM_REQUEST)),
    ctx.seenAt,
  );
}

export const altoShaam: Connector = {
  id: SOURCE,
  name: "Alto-Shaam How to Buy",
  homepage: ALTO_SHAAM_PAGE_URL,
  terms: {
    status: "allowed",
    checkedOn: "2026-12-23",
    note: "robots.txt blocks only /admin, /my-account and /search. The site's Terms & Conditions page holds sales and purchase terms only; no website terms restrict automated access or reuse.",
  },
  brands: ["Alto-Shaam"],
  kinds: ["service_agent", "dealer", "rep"],
  coverage: "full_list",
  needsZip: false,
  fetch: (ctx) => ctx.cached(`${SOURCE}:all`, () => loadAll(ctx)),
};
