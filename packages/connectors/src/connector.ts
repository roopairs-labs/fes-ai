import type { PoliteHttp } from "./core/http";
import type { CoverageMode, GeoPoint, Listing, ListingKind } from "./types";

export type ConnectorContext = {
  http: PoliteHttp;
  /** ISO time stamped on every row from this run. */
  seenAt: string;
  /** Memoize an expensive load (a full list, a page config) for the client's cache TTL. */
  cached<T>(key: string, load: () => Promise<T>): Promise<T>;
};

/** A resolved search location. Full-list connectors ignore it; the search layer filters by distance. */
export type Where = { point: GeoPoint; zip: string | null; radiusMiles: number };

type SourceInfo = {
  id: string;
  name: string;
  homepage: string;
};

export type RunnableTerms = {
  status: "allowed" | "unclear";
  checkedOn: string;
  note: string;
};

/** A source we may call: request builder, zod parser and normalizer composed into fetch(). */
export type Connector = SourceInfo & {
  terms: RunnableTerms;
  /** Brands this source vouches for. Empty means brand-agnostic (for example a trade directory). */
  brands: readonly string[];
  kinds: readonly ListingKind[];
  coverage: CoverageMode;
  needsZip: boolean;
  fetch(ctx: ConnectorContext, where: Where): Promise<Listing[]>;
};

/** A source whose terms or robots.txt forbid automated access. It has no fetch code on purpose. */
export type BlockedSource = SourceInfo & {
  terms: { status: "blocked"; checkedOn: string; reason: string };
};

export type RegistryEntry = Connector | BlockedSource;

export function isRunnable(entry: RegistryEntry): entry is Connector {
  return entry.terms.status !== "blocked";
}
