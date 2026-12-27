/* The manufacturer_locator phase payload. Kept free of imports so the web
   app can read the shape (type-only) without pulling in the connectors. */

export const LOCATOR_TOOL_NAME = "manufacturer_locator";

export const COVERAGE_NOT_CONFIRMED = "Coverage not confirmed";
export const HOURS_NOT_CONFIRMED = "Hours not confirmed";

/** Where a row's label comes from. Only a manufacturer's own locator earns "Listed by". */
export type LocatorLabelKind = "listed_by" | "per_cfesa";

export type LocatorListing = {
  /** Stable within one result: source plus name plus address. */
  id: string;
  name: string;
  address: string | null;
  /** Where the source puts the row, so the results map can pin it. Missing
   *  on answers saved before the map, which read "Location not mapped". */
  lat?: number | null;
  lng?: number | null;
  miles: number;
  phone: string | null;
  website: string | null;
  /** The source page a person can open to check the row. */
  sourceUrl: string;
  /** Connector id, for example "true-mfg" or "cfesa". */
  source: string;
  /** Human name of the source, for example "True service locator". */
  sourceName: string;
  /** Exactly "Listed by <manufacturer>" or "Per CFESA". */
  label: string;
  labelKind: LocatorLabelKind;
  /** The source's own words about the row, for example "Service Location". */
  detail: string | null;
  kind: string;
  /** "Coverage not confirmed" unless the source states coverage. */
  coverage: string;
  /** "Hours not confirmed" unless the source states hours. */
  hours: string;
  seenAt: string;
};

export type LocatorSourceStatus = {
  id: string;
  name: string;
  /** The source's public page, for a person to open. Missing on answers saved before it. */
  url?: string;
  status: "ok" | "skipped" | "error" | "disabled";
  count: number;
  /** Why it was skipped, why it failed, or why it is off. */
  note: string | null;
};

export type LocatorOutput = {
  brand: string;
  /** What the search was centered on: the ZIP, or the city and the ZIP that stood in for it. */
  origin: { label: string; zip: string; lat?: number; lng?: number };
  radiusMiles: number;
  /** Manufacturer locator rows first, then CFESA, each nearest first. */
  results: LocatorListing[];
  sources: LocatorSourceStatus[];
  notes: string[];
  /** True when this answer came from the 24 hour cache. */
  cached: boolean;
  fetchedAt: string;
};

export type LocatorInput = {
  brand: string;
  zip?: string;
  place?: string;
  radiusMiles?: number;
  limit?: number;
};

/** What the fes_locator phase stores. */
export type LocatorResult = {
  tool: typeof LOCATOR_TOOL_NAME;
  input: LocatorInput;
  output: LocatorOutput;
};

/** Every source that ran failed, so an empty answer means "could not search", not "no matches". */
export function allSourcesFailed(sources: LocatorSourceStatus[]): boolean {
  const ran = sources.filter((s) => s.status === "ok" || s.status === "error");
  return ran.length > 0 && ran.every((s) => s.status === "error");
}
