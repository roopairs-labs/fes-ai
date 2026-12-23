import { z } from "zod";
import type { Connector, ConnectorContext } from "../connector";
import { SourceFormatError } from "../core/errors";
import { looseString, parseWith } from "../core/parse";
import { clean, decodeEntities, joinAddress, toCoordinate, toPhone, toWebsite } from "../core/text";
import type { Listing } from "../types";

const SOURCE = "jackson";
export const JACKSON_AGENTS_URL = "https://www.jacksonwws.com/find-an-agent/";

/** The page writes every agent as a JS object literal: `markers[0] = { title: "...", lat: 46.6, ... };` */
const MARKER = /markers\[\d+\]\s*=\s*\{([\s\S]*?)\};/g;
const FIELD = /(\w+):\s*("(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?)\s*,?/g;

const JacksonRow = z.object({
  title: looseString,
  lat: looseString,
  lng: looseString,
  contact_category: looseString,
  contact_company_name: looseString,
  contact_company_street_address: looseString,
  contact_company_city_state_zip: looseString,
  contact_company_phone: looseString,
  company_toll_free_phone: looseString,
  contact_company_website_url: looseString,
});
export type JacksonRow = z.output<typeof JacksonRow>;

function literalValue(raw: string): string {
  if (!raw.startsWith('"')) return raw;
  try {
    return JSON.parse(raw) as string;
  } catch {
    return raw.slice(1, -1);
  }
}

export function parseJacksonPage(html: string): JacksonRow[] {
  const rows: unknown[] = [];
  for (const marker of html.matchAll(MARKER)) {
    const fields: Record<string, string> = {};
    for (const [, key, raw] of (marker[1] ?? "").matchAll(FIELD)) {
      if (key && raw !== undefined) fields[key] = literalValue(raw);
    }
    rows.push(fields);
  }
  if (rows.length === 0) throw new SourceFormatError(SOURCE, "no markers[] entries found");
  return parseWith(SOURCE, z.array(JacksonRow), rows);
}

export function normalizeJackson(rows: JacksonRow[], seenAt: string): Listing[] {
  return rows.flatMap((row): Listing[] => {
    if (clean(row.contact_category) !== "Service Agent") return [];
    const name = clean(row.contact_company_name) ?? clean(row.title);
    if (!name) return [];
    return [
      {
        source: SOURCE,
        sourceUrl: JACKSON_AGENTS_URL,
        seenAt,
        kind: "service_agent",
        name: decodeEntities(name),
        address: joinAddress([row.contact_company_street_address, row.contact_company_city_state_zip]),
        lat: toCoordinate(row.lat, 90),
        lng: toCoordinate(row.lng, 180),
        phone: toPhone(row.contact_company_phone) ?? toPhone(row.company_toll_free_phone),
        website: toWebsite(row.contact_company_website_url),
        brands: ["Jackson"],
        evidenceLabel: "Listed by Jackson",
      },
    ];
  });
}

async function loadAll(ctx: ConnectorContext): Promise<Listing[]> {
  return normalizeJackson(parseJacksonPage(await ctx.http.text(JACKSON_AGENTS_URL)), ctx.seenAt);
}

export const jackson: Connector = {
  id: SOURCE,
  name: "Jackson Find a Service Agent",
  homepage: JACKSON_AGENTS_URL,
  terms: {
    status: "allowed",
    checkedOn: "2026-12-23",
    note: "robots.txt blocks only /wp-admin/ (Crawl-delay 10). The site links purchase terms, sale terms and a privacy policy only; none restricts automated access or reuse.",
  },
  brands: ["Jackson"],
  kinds: ["service_agent"],
  coverage: "full_list",
  needsZip: false,
  fetch: (ctx) => ctx.cached(`${SOURCE}:all`, () => loadAll(ctx)),
};
