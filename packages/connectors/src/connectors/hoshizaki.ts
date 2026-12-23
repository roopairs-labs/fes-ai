import { z } from "zod";
import type { Connector, ConnectorContext } from "../connector";
import { SourceFormatError } from "../core/errors";
import { looseNumber, looseString, parseJsonText, parseWith } from "../core/parse";
import { clean, toCoordinate } from "../core/text";
import type { Listing } from "../types";

const SOURCE = "hoshizaki";
export const HOSHIZAKI_LOCATOR_URL =
  "https://halocatorprod.powerappsportals.com/ServiceRepLocator/";

/** Reps Hoshizaki marks as residential only are out of scope for commercial food equipment. */
const OUT_OF_SCOPE_SERVICE_TYPES = new Set(["Residential Only"]);

const HoshizakiRow = z.object({
  name: z.string(),
  lat: looseNumber,
  long: looseNumber,
  address: looseString,
  servicetypeLabel: looseString,
  territory: looseString,
  phone: looseString,
  preferredRep: z.boolean().nullish(),
});
export type HoshizakiRow = z.output<typeof HoshizakiRow>;

const ACCOUNT_DATA = /const\s+accountData\s*=\s*(\[[\s\S]*?\])\s*;/;

/** The portal page embeds every rep as `const accountData = [...]`, a JSON-compatible literal. */
export function parseHoshizakiPage(html: string): HoshizakiRow[] {
  const match = ACCOUNT_DATA.exec(html);
  if (!match?.[1]) throw new SourceFormatError(SOURCE, "accountData array not found");
  return parseWith(SOURCE, z.array(HoshizakiRow), parseJsonText(SOURCE, match[1]));
}

export function normalizeHoshizaki(rows: HoshizakiRow[], seenAt: string): Listing[] {
  return rows.flatMap((row): Listing[] => {
    const serviceType = clean(row.servicetypeLabel);
    if (serviceType && OUT_OF_SCOPE_SERVICE_TYPES.has(serviceType)) return [];
    const details = [serviceType, row.preferredRep ? "preferred rep" : null]
      .filter(Boolean)
      .join(", ");
    return [
      {
        source: SOURCE,
        sourceUrl: HOSHIZAKI_LOCATOR_URL,
        seenAt,
        kind: "service_agent",
        name: clean(row.name) ?? row.name,
        address: clean(row.address?.replace(/,(?=\S)/g, ", ")),
        lat: toCoordinate(row.lat, 90),
        lng: toCoordinate(row.long, 180),
        phone: clean(row.phone),
        website: null,
        brands: ["Hoshizaki"],
        evidenceLabel: details ? `Listed by Hoshizaki (${details})` : "Listed by Hoshizaki",
      },
    ];
  });
}

async function loadAll(ctx: ConnectorContext): Promise<Listing[]> {
  return normalizeHoshizaki(
    parseHoshizakiPage(await ctx.http.text(HOSHIZAKI_LOCATOR_URL)),
    ctx.seenAt,
  );
}

export const hoshizaki: Connector = {
  id: SOURCE,
  name: "Hoshizaki service rep locator",
  homepage: HOSHIZAKI_LOCATOR_URL,
  terms: {
    status: "unclear",
    checkedOn: "2026-12-22",
    note: "The portal host has no robots.txt; hoshizakiamerica.com allows crawling with Crawl-delay 10. Only sales terms were found.",
  },
  brands: ["Hoshizaki"],
  kinds: ["service_agent"],
  coverage: "full_list",
  needsZip: false,
  fetch: (ctx) => ctx.cached(`${SOURCE}:all`, () => loadAll(ctx)),
};
