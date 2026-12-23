import { z } from "zod";
import type { Connector, ConnectorContext, RunnableTerms, Where } from "../connector";
import { looseNumber, looseString, parseWith } from "../core/parse";
import { clean, joinAddress, toCoordinate, toPhone, toWebsite } from "../core/text";
import type { Listing, ListingKind } from "../types";

/**
 * Generic client for locators hosted on Bullseye Locations. The public search key is read at
 * runtime from the interface configuration the locator page loads. It is never stored in code.
 */
export type BullseyeInterface = {
  id: string;
  name: string;
  brand: string;
  /** Subdomain of bullseyelocations.com that serves the locator page. */
  subdomain: string;
  interfaceName: string;
  /** Path prefix of the public page on the subdomain: "local" (default) or "pages". */
  pagePath?: "local" | "pages";
  /**
   * Keep only rows whose Bullseye category names include this one. For interfaces shared by
   * several brands, so a row is "Listed by <brand>" only when that brand's category lists it.
   */
  category?: string;
  kind: ListingKind;
  terms: RunnableTerms;
};

export function bullseyePageUrl(spec: Pick<BullseyeInterface, "subdomain" | "interfaceName" | "pagePath">): string {
  return `https://${spec.subdomain}.bullseyelocations.com/${spec.pagePath ?? "local"}/${spec.interfaceName}`;
}

function categoryNames(row: BullseyeRow): string[] {
  return (clean(row.CategoryNames) ?? "")
    .split(",")
    .map((c) => c.trim())
    .filter(Boolean);
}

const PAGE_SIZE = 100;

export function bullseyeConfigUrl(interfaceName: string): string {
  return `https://wswrapper.bullseyelocations.com/InterfaceConfiguration/GetInterfaceConfiguration?interfaceName=${encodeURIComponent(interfaceName)}`;
}

const BullseyeConfig = z.object({
  clientId: z.number(),
  apiKey: z.string().min(1),
  currentInterfaceConfigurationID: z.number(),
  interfaceConfigCategories: z.array(z.object({ categoryId: z.number() })).nullish(),
});
export type BullseyeConfig = z.output<typeof BullseyeConfig>;

export function parseBullseyeConfig(source: string, data: unknown): BullseyeConfig {
  return parseWith(source, BullseyeConfig, data);
}

/** The DoSearch2 call the locator page makes, with the ZIP and point of our search. */
export function bullseyeSearchUrl(config: BullseyeConfig, where: Where & { zip: string }): string {
  const params = new URLSearchParams({
    countryId: "1",
    radius: String(Math.round(where.radiusMiles)),
    latitude: String(where.point.lat),
    longitude: String(where.point.lng),
    postalCode: where.zip,
    CategoryLimiterIDs: (config.interfaceConfigCategories ?? []).map((c) => c.categoryId).join(","),
    InterfaceID: String(config.currentInterfaceConfigurationID),
    pageSize: String(PAGE_SIZE),
    startIndex: "0",
    ClientId: String(config.clientId),
    ApiKey: config.apiKey,
  });
  return `https://ws.bullseyelocations.com/RestSearch.svc/DoSearch2?${params.toString()}`;
}

const BullseyeRow = z.object({
  Id: z.number(),
  Name: z.string(),
  Address1: looseString,
  Address2: looseString,
  City: looseString,
  State: looseString,
  PostCode: looseString,
  Latitude: looseNumber,
  Longitude: looseNumber,
  PhoneNumber: looseString,
  URL: looseString,
  CategoryNames: looseString,
});
export type BullseyeRow = z.output<typeof BullseyeRow>;

const BullseyeSearch = z.object({ ResultList: z.array(BullseyeRow) });

export function parseBullseyeSearch(source: string, data: unknown): BullseyeRow[] {
  return parseWith(source, BullseyeSearch, data).ResultList;
}

export function normalizeBullseye(
  spec: BullseyeInterface,
  rows: BullseyeRow[],
  seenAt: string,
): Listing[] {
  const pageUrl = bullseyePageUrl(spec);
  const kept = spec.category
    ? rows.filter((row) => categoryNames(row).includes(spec.category!))
    : rows;
  return kept.map((row) => {
    const category = spec.category ?? clean(row.CategoryNames);
    const stateZip = [clean(row.State), clean(row.PostCode)].filter(Boolean).join(" ");
    return {
      source: spec.id,
      sourceUrl: pageUrl,
      seenAt,
      kind: spec.kind,
      name: clean(row.Name) ?? row.Name,
      address: joinAddress([row.Address1, row.Address2, row.City, stateZip]),
      lat: toCoordinate(row.Latitude, 90),
      lng: toCoordinate(row.Longitude, 180),
      phone: toPhone(row.PhoneNumber),
      website: toWebsite(row.URL),
      brands: [spec.brand],
      evidenceLabel: category ? `Listed by ${spec.brand} (${category})` : `Listed by ${spec.brand}`,
    };
  });
}

async function search(
  spec: BullseyeInterface,
  ctx: ConnectorContext,
  where: Where & { zip: string },
) {
  const config = await ctx.cached(`${spec.id}:config`, async () =>
    parseBullseyeConfig(spec.id, await ctx.http.json(bullseyeConfigUrl(spec.interfaceName))),
  );
  const rows = parseBullseyeSearch(spec.id, await ctx.http.json(bullseyeSearchUrl(config, where)));
  return normalizeBullseye(spec, rows, ctx.seenAt);
}

export function bullseyeConnector(spec: BullseyeInterface): Connector {
  return {
    id: spec.id,
    name: spec.name,
    homepage: bullseyePageUrl(spec),
    terms: spec.terms,
    brands: [spec.brand],
    kinds: [spec.kind],
    coverage: "near_point",
    needsZip: true,
    async fetch(ctx, where) {
      const { zip } = where;
      return zip ? search(spec, ctx, { ...where, zip }) : [];
    },
  };
}

export const pitco = bullseyeConnector({
  id: "pitco",
  name: "Pitco ASAP service locator",
  brand: "Pitco",
  subdomain: "southbendnc",
  interfaceName: "PitcoServiceLocator",
  kind: "service_agent",
  terms: {
    status: "allowed",
    checkedOn: "2026-12-23",
    note: "Bullseye robots.txt allows /local/; the API hosts have no robots.txt. pitco.com and middleby.com publish no website terms, and Bullseye's terms are a customer subscription agreement with no scraping clause.",
  },
});

/** Southbend shares one Bullseye interface with Crown; only rows in the Southbend category count. */
export const southbend = bullseyeConnector({
  id: "southbend",
  name: "Southbend service agent locator",
  brand: "Southbend",
  subdomain: "carter-hoffmann",
  interfaceName: "SouthbendCrownServiceAgents",
  pagePath: "pages",
  category: "Southbend Service Agents",
  kind: "service_agent",
  terms: {
    status: "allowed",
    checkedOn: "2026-12-23",
    note: "Bullseye robots.txt allows /pages/; the API hosts have no robots.txt. southbendnc.com and middleby.com publish no website terms; Bullseye's terms have no scraping clause.",
  },
});
