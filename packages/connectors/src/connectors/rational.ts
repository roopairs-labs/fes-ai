import { z } from "zod";
import type { Connector, ConnectorContext } from "../connector";
import { SourceFormatError } from "../core/errors";
import { looseNumber, looseString, parseWith } from "../core/parse";
import { clean, joinAddress, toCoordinate, toPhone, toWebsite } from "../core/text";
import type { Listing } from "../types";

const SOURCE = "rational";
export const RATIONAL_PAGE_URL =
  "https://www.rational-online.com/en_us/customercare/rational-service-partner/";
/** The JSON file the Service Partner page loads: every partner worldwide in one list. */
export const RATIONAL_DATA_URL = "https://www.rational-online.com/en_us/system/servicepartnerjson.json";

const RationalRow = z.object({
  name: z.string(),
  address: looseString,
  city: looseString,
  state: looseString,
  zip: looseString,
  country: looseString,
  location: z.object({ lat: looseNumber, lng: looseNumber }).nullish(),
  phone: z.array(z.string()).nullish(),
  servicePhone: looseString,
  url: looseString,
});
export type RationalRow = z.output<typeof RationalRow>;

export function parseRational(data: unknown): RationalRow[] {
  return parseWith(SOURCE, z.object({ partner: z.array(RationalRow) }), data).partner;
}

/** Some partners have an email in a phone field; toPhone skips those. */
function firstPhone(values: Array<string | null | undefined>): string | null {
  return values.map(toPhone).find((v): v is string => v !== null) ?? null;
}

export function normalizeRational(rows: RationalRow[], seenAt: string): Listing[] {
  return rows.map((row) => {
    const stateZip = [clean(row.state), clean(row.zip)].filter(Boolean).join(" ");
    return {
      source: SOURCE,
      sourceUrl: RATIONAL_PAGE_URL,
      seenAt,
      kind: "service_agent",
      name: clean(row.name) ?? row.name,
      address: joinAddress([row.address, row.city, stateZip, row.country]),
      lat: toCoordinate(row.location?.lat, 90),
      lng: toCoordinate(row.location?.lng, 180),
      phone: firstPhone([row.servicePhone, ...(row.phone ?? [])]),
      website: toWebsite(row.url),
      brands: ["Rational"],
      evidenceLabel: "Listed by Rational",
    };
  });
}

/** The list is worldwide and some of its points are wrong: on 2026-12-27 a company in Japan was
 *  placed in Massachusetts. A US search needs the US and its neighbors. */
const COUNTRIES = ["US", "CA", "MX"];

async function loadAll(ctx: ConnectorContext): Promise<Listing[]> {
  const rows = parseRational(await ctx.http.json(RATIONAL_DATA_URL));
  const kept = rows.filter(({ country }) => COUNTRIES.includes(country ?? ""));
  if (kept.length === 0) throw new SourceFormatError(SOURCE, `no partner in ${COUNTRIES.join(", ")}`);
  return normalizeRational(kept, ctx.seenAt);
}

export const rational: Connector = {
  id: SOURCE,
  name: "Rational Service Partner locator",
  homepage: RATIONAL_PAGE_URL,
  terms: {
    status: "allowed",
    checkedOn: "2026-12-23",
    note: "robots.txt is `Allow: /`. The site has an imprint and sales terms only; neither restricts automated access or reuse.",
  },
  brands: ["Rational"],
  kinds: ["service_agent"],
  coverage: "full_list",
  needsZip: false,
  fetch: (ctx) => ctx.cached(`${SOURCE}:all`, () => loadAll(ctx)),
};
