"use client";

import { useEffect, useMemo } from "react";
import { useAction } from "convex/react";
import { api } from "@whirl/backend/convex/_generated/api";

import {
  requestCompanyLocations,
  useCompanyLocations,
  type CompanyLocations,
} from "@/lib/fes-locations";
import { pickLocation, type FesMapView, type LngLat, type MapCompany } from "./map-view";

/** A company's pin: a point, `null` when it has no location on file,
 *  "failed" when the lookup itself failed (offer a retry), or `undefined`
 *  while the lookup is still running (or hasn't been asked for). */
export type PointState = LngLat | null | "failed" | undefined;
export type CompanyPoints = ReadonlyMap<string, PointState>;

export function isPoint(state: PointState): state is LngLat {
  return typeof state === "object" && state !== null;
}

/** One company's pin from the tool result, else from its looked-up profile. */
export function pointFor(
  company: MapCompany,
  entry: CompanyLocations | undefined,
  origin: FesMapView["origin"],
): PointState {
  if (company.point || company.external) return company.point;
  if (!entry || entry.status === "loading") return undefined;
  if (entry.status === "failed") return "failed";
  return pickLocation(entry.locations, { origin, place: company.place });
}

/* Where each company in a view sits. Points from the tool result win; the
   rest come from profile lookups that `useLocateCompanies` starts. */
export function useCompanyPoints(view: FesMapView): CompanyPoints {
  const locations = useCompanyLocations();
  return useMemo(() => {
    const points = new Map<string, PointState>();
    for (const company of view.companies) {
      points.set(company.slug, pointFor(company, locations.get(company.slug), view.origin));
    }
    return points;
  }, [view, locations]);
}

/** Start the profile lookups for a view's unpinned companies, and keep
 *  them while the view is mounted. */
export function useLocateCompanies(view: FesMapView): void {
  const load = useAction(api.fes.actions.getCompany);
  const slugs = view.companies
    .filter((company) => !company.point && !company.external)
    .map((company) => company.slug)
    .join("\n");

  useEffect(() => {
    if (!slugs) return;
    return requestCompanyLocations(slugs.split("\n"), load);
  }, [slugs, load]);
}
