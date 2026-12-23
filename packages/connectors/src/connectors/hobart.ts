import { z } from "zod";
import type { Connector, ConnectorContext } from "../connector";
import { SourceFormatError } from "../core/errors";
import { looseNumber, looseString, parseJsonText, parseWith } from "../core/parse";
import { clean, htmlToText, toCoordinate, toWebsite } from "../core/text";
import type { Listing, ListingKind } from "../types";

const SOURCE = "hobart";
const ORIGIN = "https://www.hobartcorp.com";
export const HOBART_LOCATIONS_URL = `${ORIGIN}/locations?s=342`;

export function hobartZipSearchUrl(zip: string): string {
  return `${ORIGIN}/api/locations/zipsearch?zip=${encodeURIComponent(zip)}&format=json`;
}

/** Hobart's own filter options on /locations, keyed by the row's `type`. */
const HOBART_TYPES: Record<number, { kind: ListingKind; label: string }> = {
  340: { kind: "corporate", label: "Corporate Offices" },
  341: { kind: "dealer", label: "Foodservice Dealer Locations" },
  342: { kind: "service_agent", label: "Service Locations" },
  481: { kind: "parts", label: "Parts Locations" },
  560: { kind: "dealer", label: "Food Retail Dealer Locations" },
};

const HobartRow = z.object({
  id: z.union([z.string(), z.number()]).transform(String),
  title: z.string(),
  type: z.union([z.number(), z.string()]).transform(Number),
  address: looseString,
  lat: looseNumber,
  lon: looseNumber,
  phone: looseString,
  phoneNumber: looseString,
  websiteURL: looseString,
  alias: looseString,
});
export type HobartRow = z.output<typeof HobartRow>;

const HobartSettings = z.object({
  hobart_contact_us: z.object({ location_data: z.array(HobartRow) }),
});

const SETTINGS_SCRIPT =
  /<script[^>]*data-drupal-selector="drupal-settings-json"[^>]*>([\s\S]*?)<\/script>/;

export function parseHobartPage(html: string): HobartRow[] {
  const match = SETTINGS_SCRIPT.exec(html);
  if (!match?.[1]) throw new SourceFormatError(SOURCE, "drupal-settings-json script not found");
  return parseWith(SOURCE, HobartSettings, parseJsonText(SOURCE, match[1])).hobart_contact_us
    .location_data;
}

const ZipSearch = z.object({
  lat: looseNumber,
  lon: looseNumber,
  results: z.array(z.union([z.string(), z.number()]).transform(String)),
});

/** Hobart's ZIP lookup: the location ids Hobart itself names as nearest. */
export function parseHobartZipSearch(data: unknown): { nearestIds: string[] } {
  return { nearestIds: parseWith(SOURCE, ZipSearch, data).results };
}

export function normalizeHobart(
  rows: HobartRow[],
  seenAt: string,
  nearest: { zip: string; ids: string[] } | null,
): Listing[] {
  const nearestIds = new Set(nearest?.ids ?? []);
  return rows.flatMap((row): Listing[] => {
    const type = HOBART_TYPES[row.type];
    if (!type) return [];
    const nearestNote =
      nearest && nearestIds.has(row.id) ? `, Hobart's nearest location for ${nearest.zip}` : "";
    return [
      {
        source: SOURCE,
        sourceUrl: row.alias ? `${ORIGIN}${row.alias}` : HOBART_LOCATIONS_URL,
        seenAt,
        kind: type.kind,
        name: clean(row.title) ?? row.title,
        address: row.address ? htmlToText(row.address) || null : null,
        lat: toCoordinate(row.lat, 90),
        lng: toCoordinate(row.lon, 180),
        phone: clean(row.phoneNumber) ?? clean(row.phone),
        website: toWebsite(row.websiteURL),
        brands: ["Hobart"],
        evidenceLabel: `Listed by Hobart (${type.label}${nearestNote})`,
      },
    ];
  });
}

async function nearestFor(ctx: ConnectorContext, zip: string | null) {
  if (!zip) return null;
  const { nearestIds } = parseHobartZipSearch(await ctx.http.json(hobartZipSearchUrl(zip)));
  return { zip, ids: nearestIds };
}

export const hobart: Connector = {
  id: SOURCE,
  name: "Hobart Find Service",
  homepage: HOBART_LOCATIONS_URL,
  terms: {
    status: "unclear",
    checkedOn: "2026-12-22",
    note: "robots.txt allows /locations and /api/locations. The terms link redirects to a login page, so no terms were readable.",
  },
  brands: ["Hobart"],
  kinds: ["service_agent", "parts", "dealer", "corporate"],
  coverage: "full_list",
  needsZip: false,
  async fetch(ctx, where) {
    const rows = await ctx.cached(`${SOURCE}:rows`, async () =>
      parseHobartPage(await ctx.http.text(HOBART_LOCATIONS_URL)),
    );
    return normalizeHobart(rows, ctx.seenAt, await nearestFor(ctx, where.zip));
  },
};
