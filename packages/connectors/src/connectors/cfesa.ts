import { z } from "zod";
import type { Connector, ConnectorContext } from "../connector";
import { looseNumber, looseString, parseWith } from "../core/parse";
import { clean, toCoordinate, toPhone, toWebsite } from "../core/text";
import type { Listing } from "../types";

const SOURCE = "cfesa";
export const CFESA_PAGE_SIZE = 100;
const MAX_PAGES = 20;

export function cfesaListingsUrl(page: number): string {
  return `https://cfesa.com/wp-json/directorist/v1/listings?per_page=${CFESA_PAGE_SIZE}&page=${page}`;
}

const CfesaRow = z.object({
  id: z.number(),
  name: z.string(),
  permalink: z.string(),
  status: looseString,
  address: looseString,
  latitude: looseNumber,
  longitude: looseNumber,
  phone: looseString,
  phone_2: looseString,
  website: looseString,
});
export type CfesaRow = z.output<typeof CfesaRow>;

export function parseCfesaPage(data: unknown): CfesaRow[] {
  return parseWith(SOURCE, z.array(CfesaRow), data);
}

export function normalizeCfesa(rows: CfesaRow[], seenAt: string): Listing[] {
  return rows
    .filter((row) => (row.status ?? "publish") === "publish")
    .map((row) => ({
      source: SOURCE,
      sourceUrl: row.permalink,
      seenAt,
      kind: "service_agent",
      name: clean(row.name) ?? row.name,
      address: clean(row.address),
      lat: toCoordinate(row.latitude, 90),
      lng: toCoordinate(row.longitude, 180),
      phone: toPhone(row.phone) ?? toPhone(row.phone_2),
      website: toWebsite(row.website),
      brands: [],
      evidenceLabel: "CFESA member",
    }));
}

async function loadAll(ctx: ConnectorContext): Promise<Listing[]> {
  const rows: CfesaRow[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const batch = parseCfesaPage(await ctx.http.json(cfesaListingsUrl(page)));
    rows.push(...batch);
    if (batch.length < CFESA_PAGE_SIZE) break;
  }
  return normalizeCfesa(rows, ctx.seenAt);
}

export const cfesa: Connector = {
  id: SOURCE,
  name: "CFESA member directory",
  homepage: "https://cfesa.com/directory/",
  terms: {
    status: "allowed",
    checkedOn: "2026-12-22",
    note: "robots.txt blocks only /wp-admin and signals ai-input=yes, ai-train=no. No terms page found.",
  },
  brands: [],
  kinds: ["service_agent"],
  coverage: "full_list",
  needsZip: false,
  fetch: (ctx) => ctx.cached(`${SOURCE}:all`, () => loadAll(ctx)),
};
