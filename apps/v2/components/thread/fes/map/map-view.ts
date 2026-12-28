import type {
  CompanyCard,
  CompanyLocation,
  FesResultFor,
} from "@whirl/backend/convex/fes/schemas";
import type { LocatorResult } from "@whirl/backend/convex/fes/locatorTypes";

import { listingRequestPrefill } from "@/components/requests/request-prefill";
import type { RequestPrefill } from "@/components/requests/request-service-form";
import { plural, safeHref, titleFromSlug } from "../fes-format";

/* The results map's data, built from saved FES phases. Pure, so the list,
   the panel and the tests all read the same shape. A company's pin comes
   from the tool result when it carries coordinates; otherwise the map looks
   the location up from the company profile (use-company-points.ts). */

export type LngLat = { lng: number; lat: number };

export type MapCompany = {
  slug: string;
  name: string;
  place: string | null;
  miles: number | null;
  /** Coordinates the tool result already carried, if any. */
  point: LngLat | null;
  types: string[];
  phone: string | null;
  /** Set for a company that is not a FES Directory record (a public
   *  locator row): no profile to look up or open, only its source page.
   *  Its pin is `point` or nothing. */
  external?: { sourceUrl: string | null; label: string };
};

export type FesMapView = {
  /** Stable per saved phase, so selection and auto-open survive re-renders. */
  id: string;
  heading: string;
  /** The searched place, when the tool told us where it is. */
  origin: (LngLat & { label: string }) | null;
  companies: MapCompany[];
  /** What the search was given, for the Request service form in a profile
   *  opened from here. The map itself doesn't use it. */
  requestPrefill?: RequestPrefill;
  /** The result's place in the chat, so a company's row and its profile share
   *  one Request service form. */
  savedPhase?: string;
};

type ListingsResult = FesResultFor<"fes_listings">;

export type ListingsSummary = {
  cards: CompanyCard[];
  heading: string;
  notes: string[];
  hasMore: boolean;
  origin: FesMapView["origin"];
};

export function summarizeListings(result: ListingsResult): ListingsSummary {
  switch (result.tool) {
    case "nearby":
      return {
        cards: result.output.results,
        heading: `Near ${result.output.origin.label}`,
        notes: result.output.notes,
        hasMore: false,
        origin: validOrigin(result.output.origin),
      };
    case "find_by_brand":
      return {
        cards: result.output.results,
        heading: result.output.brand.name,
        notes: result.output.notes,
        hasMore: result.output.hasMore,
        origin: null,
      };
    case "search_companies": {
      const query = typeof result.input.query === "string" ? result.input.query : null;
      return {
        cards: result.output.results,
        heading: query ? `“${query}”` : "FES Directory",
        notes: result.output.notes,
        hasMore: result.output.hasMore,
        origin: null,
      };
    }
  }
}

/** An origin MapLibre can draw, or null (a bad latitude would throw inside the map). */
function validOrigin(origin: { label: string; lat: number; lng: number }): FesMapView["origin"] {
  const point = cardPoint(origin);
  return point ? { ...point, label: origin.label } : null;
}

export function cardPoint(card: { lat?: number | null; lng?: number | null }): LngLat | null {
  return isCoordinate(card.lat, card.lng) ? { lat: card.lat, lng: card.lng as number } : null;
}

function isCoordinate(lat: unknown, lng: unknown): lat is number {
  return (
    typeof lat === "number" &&
    typeof lng === "number" &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    Math.abs(lat) <= 90 &&
    Math.abs(lng) <= 180 &&
    !(lat === 0 && lng === 0)
  );
}

export function mapCompanyFromCard(card: CompanyCard): MapCompany {
  return {
    slug: card.slug,
    name: card.name,
    place: card.place,
    miles: card.miles,
    point: cardPoint(card),
    types: card.types,
    phone: card.phone,
  };
}

export function mapViewFromListings(result: ListingsResult, id: string, savedPhase?: string): FesMapView {
  const summary = summarizeListings(result);
  return {
    id,
    heading: summary.heading,
    origin: summary.origin,
    companies: summary.cards.map(mapCompanyFromCard),
    requestPrefill: listingRequestPrefill(result),
    savedPhase,
  };
}

export function mapViewFromCoverage(result: FesResultFor<"fes_coverage">, id: string): FesMapView | null {
  const { company } = result.output;
  const slug = typeof result.input.slug === "string" ? result.input.slug : company?.slug;
  if (!slug) return null;
  const name = company?.name ?? titleFromSlug(slug);
  /* The place the coverage was asked about (or the branch the check named)
     decides which of the company's branches to pin. */
  const place =
    result.output.nearestBranch?.label ?? (typeof result.input.place === "string" ? result.input.place : null);
  return {
    id,
    heading: name,
    origin: null,
    companies: [{ slug, name, place, miles: result.output.nearestBranch?.miles ?? null, point: null, types: [], phone: null }],
  };
}

export function mapViewFromCompare(result: FesResultFor<"fes_compare">, id: string): FesMapView | null {
  const companies = result.output.companies;
  if (companies.length === 0) return null;
  const place = typeof result.input.place === "string" ? result.input.place : null;
  return {
    id,
    heading: "Compared Service Companies",
    origin: null,
    companies: companies.map(({ slug, name }) => ({
      slug,
      name,
      place,
      miles: null,
      point: null,
      types: [],
      phone: null,
    })),
  };
}

/** manufacturer_locator rows: pinned from the source's own coordinates.
 *  Answers saved before rows carried lat and lng map nothing, and each row
 *  says "Location not mapped". */
export function mapViewFromLocator(result: LocatorResult, id: string): FesMapView {
  const { output } = result;
  const origin = cardPoint(output.origin);
  return {
    id,
    heading: `${output.brand} near ${output.origin.label}`,
    origin: origin ? { ...origin, label: output.origin.label } : null,
    companies: uniqueLocatorRows(output.results).map((row) => ({
      slug: row.id,
      name: plainDashes(row.name),
      place: row.address === null ? null : plainDashes(row.address),
      miles: row.miles,
      point: cardPoint(row),
      types: ["Service Companies"],
      phone: row.phone,
      external: { sourceUrl: safeHref(row.sourceUrl), label: row.label },
    })),
  };
}

/** Saved answers can hold the same row twice (one source listing a member
 *  twice); show it once so list numbers, pins and React keys line up. */
export function uniqueLocatorRows<T extends { id: string }>(rows: T[]): T[] {
  const seen = new Set<string>();
  return rows.filter((row) => !seen.has(row.id) && seen.add(row.id));
}

/** Source text shown in the app: no em dashes (answers saved before the server cleaned them). */
export function plainDashes(text: string): string {
  return text.replace(/\s*\u2014\s*/g, " - ");
}

/** "5 Service Companies" when every result is one, else "5 companies". */
export function countLabel(companies: { types: string[] }[]): string {
  const allService =
    companies.length > 0 &&
    companies.every((company) => company.types.includes("Service Companies"));
  return allService
    ? plural(companies.length, "Service Company", "Service Companies")
    : plural(companies.length, "company", "companies");
}

type Locatable = Pick<CompanyLocation, "lat" | "lng" | "address" | "kind">;

/** Which of a company's locations to pin: the one nearest the searched
 *  place when we know it, else the one in the card's city, else the
 *  headquarters, else the first with coordinates. */
export function pickLocation(
  locations: Locatable[],
  near: { origin?: LngLat | null; place?: string | null } = {},
): LngLat | null {
  const located = locations.flatMap((location) =>
    isCoordinate(location.lat, location.lng)
      ? [{ ...location, point: { lat: location.lat, lng: location.lng as number } }]
      : [],
  );
  if (located.length === 0) return null;

  const { origin, place } = near;
  if (origin) {
    return located.reduce((best, next) =>
      distanceSquared(next.point, origin) < distanceSquared(best.point, origin) ? next : best,
    ).point;
  }
  const inCity = place ? located.find((location) => sameCity(location.address, place)) : undefined;
  const headquarters = located.find((location) => /^(hq|headquarters)$/i.test(location.kind));
  return (inCity ?? headquarters ?? located[0]).point;
}

/** "Fremont, CA" matches an address in Fremont, CA, never Fremont, NE. */
function sameCity(address: string | null, place: string): boolean {
  if (!address) return false;
  const [cityPart, statePart] = place.split(",").map((part) => part.trim().toLowerCase());
  if (!cityPart) return false;
  const lower = address.toLowerCase();
  const cityAt = lower.indexOf(cityPart);
  if (cityAt < 0) return false;
  const state = statePart?.match(/^[a-z]{2}\b/)?.[0];
  if (!state) return true;
  return new RegExp(`\\b${state}\\b`).test(lower.slice(cityAt + cityPart.length));
}

function distanceSquared(a: LngLat, b: LngLat): number {
  const dLat = a.lat - b.lat;
  // Wrap across the antimeridian: 179.9 and -179.9 are 0.2 degrees apart.
  const rawLng = Math.abs(a.lng - b.lng) % 360;
  const dLng = (rawLng > 180 ? 360 - rawLng : rawLng) * Math.cos(((a.lat + b.lat) / 2) * (Math.PI / 180));
  return dLat * dLat + dLng * dLng;
}
