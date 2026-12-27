export const LISTING_KINDS = ["service_agent", "dealer", "parts", "rep", "corporate"] as const;
export type ListingKind = (typeof LISTING_KINDS)[number];

/** One business row from a public industry source, in the shape every connector returns. */
export type Listing = {
  source: string;
  /** A page a person can open to see this company, or the locator that lists it. */
  sourceUrl: string;
  /** ISO timestamp of the fetch that produced this row. */
  seenAt: string;
  kind: ListingKind;
  name: string;
  address: string | null;
  lat: number | null;
  lng: number | null;
  phone: string | null;
  website: string | null;
  brands: string[];
  /** Honest provenance, for example "Listed by Hobart". Shown as published, never upgraded. */
  evidenceLabel: string;
};

export type GeoPoint = { lat: number; lng: number };

/** Where to search: a US ZIP or a coordinate. Exactly one of the two. */
export type SearchLocation =
  | { zip: string; lat?: never; lng?: never }
  | { zip?: never; lat: number; lng: number };

export type SearchQuery = SearchLocation & {
  brand?: string;
  kind?: ListingKind;
  radiusMiles?: number;
};

/**
 * Terms stance for a source, recorded from robots.txt and the site's terms.
 * allowed: robots allows the path and the terms have no anti-automation clause.
 * unclear: robots allows the path but no terms (or only sales terms) were found.
 * blocked: the terms ban automated access or robots disallows the path.
 */
export type TermsStatus = "allowed" | "unclear" | "blocked";

/** Full-list sources return every row and the caller filters by distance. Point sources take a location. */
export type CoverageMode = "full_list" | "near_point";
