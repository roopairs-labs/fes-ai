import type { Connector, ConnectorContext, Where } from "./connector";
import { zippopotamGeocoder, type ZipGeocoder } from "./core/geocode";
import { distanceMiles, isUsZip } from "./core/geo";
import { PoliteHttp, type PoliteHttpOptions } from "./core/http";
import { CONNECTORS, getConnector } from "./registry";
import type { GeoPoint, Listing, SearchQuery } from "./types";

export const DEFAULT_RADIUS_MILES = 50;
export const MAX_RADIUS_MILES = 250;

export type ListingResult = Listing & { distanceMiles: number };

export type SourceOutcome =
  | { source: string; status: "ok"; count: number }
  | { source: string; status: "skipped"; reason: string }
  | { source: string; status: "error"; error: string };

export type SearchResult = {
  location: GeoPoint & { zip: string | null };
  radiusMiles: number;
  results: ListingResult[];
  sources: SourceOutcome[];
};

/**
 * A shared cache behind the in-memory one, for hosts whose memory does not outlive a request
 * (a Convex action). The store owns its own expiry. Values are plain JSON.
 */
export type ConnectorCacheStore = {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
};

export type ConnectorClientOptions = PoliteHttpOptions & {
  connectors?: readonly Connector[];
  geocodeZip?: ZipGeocoder;
  /** How long full lists and page configs are reused. Default 6 hours. */
  cacheTtlMs?: number;
  store?: ConnectorCacheStore;
};

export class InvalidQueryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidQueryError";
  }
}

type CacheEntry = { value: Promise<unknown>; storedAt: number };

export type ConnectorClient = {
  /** Fan out to every eligible connector. */
  search(query: SearchQuery): Promise<SearchResult>;
  /** Run one connector by id. Throws ConnectorBlockedError for a blocked source. */
  run(id: string, query: SearchQuery): Promise<SearchResult>;
};

export function createConnectorClient(options: ConnectorClientOptions = {}): ConnectorClient {
  const http = new PoliteHttp(options);
  const now = options.now ?? Date.now;
  const connectors = options.connectors ?? CONNECTORS;
  const geocodeZip = options.geocodeZip ?? zippopotamGeocoder(http);
  const ttl = options.cacheTtlMs ?? 6 * 60 * 60 * 1_000;
  // Keyed by connector-defined names (one per source or page config), overwritten on refresh.
  const cache = new Map<string, CacheEntry>();

  function cached<T>(key: string, load: () => Promise<T>): Promise<T> {
    const hit = cache.get(key);
    if (hit && now() - hit.storedAt < ttl) return hit.value as Promise<T>;
    const store = options.store;
    const value = store ? throughStore(store, key, load) : load();
    cache.set(key, { value, storedAt: now() });
    // A failed load is dropped so the next search retries, unless a newer load already replaced it.
    value.catch(() => {
      if (cache.get(key)?.value === value) cache.delete(key);
    });
    return value;
  }

  async function resolve(query: SearchQuery): Promise<Where> {
    const radiusMiles = Math.min(query.radiusMiles ?? DEFAULT_RADIUS_MILES, MAX_RADIUS_MILES);
    if (!(radiusMiles > 0)) throw new InvalidQueryError("radiusMiles must be greater than 0");
    if (query.zip !== undefined) {
      if (!isUsZip(query.zip))
        throw new InvalidQueryError(`"${query.zip}" is not a 5-digit US ZIP`);
      const point = await geocodeZip(query.zip);
      if (!point) throw new InvalidQueryError(`ZIP ${query.zip} could not be located`);
      return { point, zip: query.zip, radiusMiles };
    }
    if (Math.abs(query.lat) > 90 || Math.abs(query.lng) > 180)
      throw new InvalidQueryError("lat/lng out of range");
    return { point: { lat: query.lat, lng: query.lng }, zip: null, radiusMiles };
  }

  async function fanOut(targets: readonly Connector[], query: SearchQuery): Promise<SearchResult> {
    const where = await resolve(query);
    const ctx: ConnectorContext = { http, seenAt: new Date(now()).toISOString(), cached };
    const runs = targets.map(
      async (connector): Promise<{ outcome: SourceOutcome; rows: ListingResult[] }> => {
        const skip = skipReason(connector, query, where);
        if (skip)
          return { outcome: { source: connector.id, status: "skipped", reason: skip }, rows: [] };
        try {
          const rows = matching(await connector.fetch(ctx, where), query, where);
          return { outcome: { source: connector.id, status: "ok", count: rows.length }, rows };
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          return { outcome: { source: connector.id, status: "error", error: message }, rows: [] };
        }
      },
    );
    const settled = await Promise.all(runs);
    return {
      location: { ...where.point, zip: where.zip },
      radiusMiles: where.radiusMiles,
      results: settled.flatMap((s) => s.rows).sort((a, b) => a.distanceMiles - b.distanceMiles),
      sources: settled.map((s) => s.outcome),
    };
  }

  return {
    search: (query) => fanOut(connectors, query),
    run: async (id, query) => fanOut([getConnector(id)], query),
  };
}

/** Read the shared store first; a store failure never fails the search, it only costs a fetch. */
async function throughStore<T>(
  store: ConnectorCacheStore,
  key: string,
  load: () => Promise<T>,
): Promise<T> {
  const hit = await store.get(key).catch(() => undefined);
  if (hit !== undefined && hit !== null) return hit as T;
  const value = await load();
  await store.set(key, value).catch(() => undefined);
  return value;
}

export function sameBrand(a: string, b: string): boolean {
  const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  return key(a) === key(b);
}

function skipReason(connector: Connector, query: SearchQuery, where: Where): string | null {
  const { brand, kind } = query;
  if (brand !== undefined && !connector.brands.some((b) => sameBrand(b, brand))) {
    return connector.brands.length === 0 ? "does not list brands" : `does not cover ${brand}`;
  }
  if (kind !== undefined && !connector.kinds.includes(kind)) return `does not list ${kind}`;
  if (connector.needsZip && !where.zip) return "needs a ZIP";
  return null;
}

/** Rows without coordinates cannot be placed within the radius, so they are left out. */
function matching(rows: Listing[], query: SearchQuery, where: Where): ListingResult[] {
  const { brand, kind } = query;
  return rows.flatMap((row): ListingResult[] => {
    if (kind !== undefined && row.kind !== kind) return [];
    if (brand !== undefined && !row.brands.some((b) => sameBrand(b, brand))) return [];
    if (row.lat === null || row.lng === null) return [];
    const miles = distanceMiles(where.point, { lat: row.lat, lng: row.lng });
    return miles <= where.radiusMiles
      ? [{ ...row, distanceMiles: Math.round(miles * 10) / 10 }]
      : [];
  });
}

let defaultClient: ConnectorClient | null = null;

/** Fan out to every eligible connector with a shared polite client. */
export function search(query: SearchQuery): Promise<SearchResult> {
  defaultClient ??= createConnectorClient();
  return defaultClient.search(query);
}
